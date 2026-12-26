// @vitest-environment node
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import http from 'node:http';
import net from 'node:net';
import { timeBudget } from './helpers/timeBudget';
import { storedWindow } from './fixtures/maintenanceDispatcher';

// =============================================================================
// Sweeps held while closed, and the closed boot (release day depends on it)
// =============================================================================
// The real lib/cronLock.ts and the real settings read over ONE client that records every table, rpc and write; then the REAL
// server.ts, booted closed with cron switched ON (node-cron is the stand-in: it hands over each job's handler instead of waiting
// for the clock), so what runs is the wrapper every job is really registered with, and a job doing work outside its lease would
// show up here. Nothing but platform_settings may be touched, and nothing written.
//
// Mutation-proved: heldByTheClose removed from withCronLease or withCronClaim (nothing else stops them); asked after the lease (the rpc
// shows); the health check back on `roles` (the boot's tables); a job's work moved outside its lease (the handlers' tables).

const h = vi.hoisted(() => ({
    rows: [] as Array<{ key: string; value: unknown }>,
    readFails: false,
    touched: [] as string[],
    rpcs: [] as string[],
    leases: [] as string[],
    writes: [] as string[],
    cronHandlers: [] as Array<() => void | Promise<void>>,
}));

vi.mock('node-cron', () => ({
    default: { schedule: (_expression: string, handler: () => void | Promise<void>) => { h.cronHandlers.push(handler); return { stop: () => undefined }; } },
}));
vi.mock('../lib/supabaseServer', async (o) => {
    const chain = (table: string): any => {
        const c: any = new Proxy({}, {
            get: (_t, verb: string) => {
                if (verb === 'then') {
                    return (ok: any, no: any) => Promise.resolve(table === 'platform_settings'
                        ? (h.readFails ? { data: null, error: { code: '08006', message: 'connection failure' } } : { data: h.rows, error: null })
                        : { data: [], error: null, count: 0 }).then(ok, no);
                }
                return (...args: unknown[]) => {
                    if (['insert', 'update', 'upsert', 'delete'].includes(verb)) h.writes.push(`${verb}:${table}:${String(JSON.stringify(args[0])).slice(0, 80)}`);
                    if (verb === 'single' || verb === 'maybeSingle') return Promise.resolve({ data: null, error: null });
                    return c;
                };
            },
        });
        return c;
    };
    return {
        ...(await o<Record<string, unknown>>()),
        supabase: {
            from: (t: string) => { h.touched.push(t); return chain(t); },
            rpc: async (fn: string, args?: { p_job_name?: string }) => {
                h.rpcs.push(fn);
                if (args?.p_job_name) h.leases.push(args.p_job_name);
                return { data: fn === 'try_acquire_cron_lock', error: null };
            },
            auth: { getUser: async () => ({ data: { user: null }, error: { message: 'no' } }) },
            channel: () => ({ httpSend: async () => undefined, subscribe: () => undefined, send: async () => undefined }),
            removeChannel: async () => undefined,
            storage: { from: () => chain('storage') },
        },
    };
});
vi.mock('../lib/audit', async (o) => ({ ...(await o<Record<string, unknown>>()), securityAudit: vi.fn() }));

const { withCronClaim, withCronLease } = await import('../lib/cronLock');
const { cache } = await import('../lib/cache');
const { getPlatformSettings } = await import('../lib/db/platform');

const closed = (phase: 'announced' | 'paused' | 'closed') => { h.rows = [{ key: 'maintenance_window', value: storedWindow(phase) }]; };
const resetCalls = () => { h.touched = []; h.rpcs = []; h.leases = []; h.writes = []; };

beforeEach(() => {
    h.rows = [];
    h.readFails = false;
    resetCalls();
    cache.invalidate('platform_settings');
});

describe('withCronLease and withCronClaim', () => {
    it('in a close (by the clock): nothing starts, no lease is taken, nothing is written', async () => {
        closed('closed');
        const fn = vi.fn(async () => undefined);
        await withCronLease('some_job', 60, fn);
        expect(await withCronClaim('some_claim', 60, fn)).toBe('held');
        expect(fn).not.toHaveBeenCalled();
        expect(h.rpcs).toEqual([]);
        expect(h.writes).toEqual([]);
    });

    it('in a close by the switch', async () => {
        h.rows = [{ key: 'maintenance_mode', value: true }];
        const fn = vi.fn(async () => undefined);
        await withCronLease('some_job', 60, fn);
        expect(await withCronClaim('some_claim', 60, fn)).toBe('held');
        expect(fn).not.toHaveBeenCalled();
        expect(h.rpcs).toEqual([]);
    });

    it('a tenants-only close holds them too: the sweeps write tenant rows', async () => {
        h.rows = [{ key: 'maintenance_window', value: storedWindow('closed', { scope: 'tenants_only' }) }];
        const fn = vi.fn(async () => undefined);
        await withCronLease('some_job', 60, fn);
        expect(fn).not.toHaveBeenCalled();
    });

    it('a close stays a close through a failed read: still held', async () => {
        closed('closed');
        await getPlatformSettings();
        h.readFails = true;
        cache.invalidate('platform_settings');
        const fn = vi.fn(async () => undefined);
        await withCronLease('some_job', 60, fn);
        expect(fn).not.toHaveBeenCalled();
        expect(h.rpcs).toEqual([]);
    });

    it.each(['announced', 'paused'] as const)('%s: they run, under the lease as ever', async (phase) => {
        closed(phase);
        const fn = vi.fn(async () => undefined);
        await withCronLease('some_job', 60, fn);
        expect(fn).toHaveBeenCalledTimes(1);
        expect(h.rpcs).toEqual(['try_acquire_cron_lock', 'release_cron_lock']);
        expect(await withCronClaim('some_claim', 60, fn)).toBe('ran');
    });

    it('no window: they run', async () => {
        const fn = vi.fn(async () => undefined);
        await withCronLease('some_job', 60, fn);
        expect(fn).toHaveBeenCalledTimes(1);
    });

    it('a run already going finishes, and gives its lease back, when the close lands under it', async () => {
        const fn = vi.fn(async () => {
            closed('closed');
            cache.invalidate('platform_settings');
            await getPlatformSettings();
        });
        await withCronLease('some_job', 60, fn);
        expect(fn).toHaveBeenCalledTimes(1);
        expect(h.rpcs).toEqual(['try_acquire_cron_lock', 'release_cron_lock']);
    });

    it('after Open up the next tick runs', async () => {
        closed('closed');
        const fn = vi.fn(async () => undefined);
        await withCronLease('some_job', 60, fn);
        expect(fn).not.toHaveBeenCalled();
        h.rows = [];
        cache.invalidate('platform_settings');
        await withCronLease('some_job', 60, fn);
        expect(fn).toHaveBeenCalledTimes(1);
    });
});

describe('the real server, booted closed with cron on', () => {
    let port = 0;
    let server: http.Server | undefined;
    const priorEnv = { PORT: process.env.PORT, CRON_DISABLED: process.env.CRON_DISABLED, NODE_ENV: process.env.NODE_ENV };
    let bootTables: string[] = [];
    let bootWrites: string[] = [];
    let bootRpcs: string[] = [];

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

    function call(method: 'GET' | 'POST', path: string, headers: Record<string, string> = {}, body?: string): Promise<{ status: number; body: any }> {
        return new Promise((resolve, reject) => {
            const req = http.request({ host: '127.0.0.1', port, method, path, headers: { 'content-type': 'application/json', ...headers } }, (res) => {
                let text = '';
                res.on('data', (d) => { text += d; });
                res.on('end', () => {
                    let parsed: unknown = text;
                    try { parsed = JSON.parse(text); } catch { /* not JSON */ }
                    resolve({ status: res.statusCode ?? 0, body: parsed });
                });
            });
            req.on('error', reject);
            if (body) req.write(body);
            req.end();
        });
    }

    beforeAll(async () => {
        closed('closed');
        cache.invalidate('platform_settings');
        resetCalls();
        h.cronHandlers = [];
        port = await freePort();
        process.env.PORT = String(port);
        delete process.env.CRON_DISABLED;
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
        // The startup check is fire and forget; let it land before the boot is judged.
        await new Promise((r) => setTimeout(r, 50));
        bootTables = [...h.touched];
        bootWrites = [...h.writes];
        bootRpcs = [...h.rpcs];
    }, timeBudget(60_000));

    afterAll(async () => {
        if (server) await new Promise<void>((resolve) => server?.close(() => resolve()));
        for (const [k, v] of Object.entries(priorEnv)) {
            if (v === undefined) delete process.env[k]; else process.env[k] = v;
        }
    });

    it('the boot reads platform_settings and nothing else, and writes nothing', () => {
        expect(new Set(bootTables)).toEqual(new Set(['platform_settings']));
        expect(bootWrites).toEqual([]);
        expect(bootRpcs).toEqual([]);
    });

    it('a closed boot answers from the settings read alone, and a save is refused with nothing touched', async () => {
        closed('closed');
        cache.invalidate('platform_settings');
        resetCalls();
        const boot = await call('GET', '/api/query?target=initial-state', { host: 'myrsi.org' });
        expect(boot.status).toBe(200);
        expect(boot.body.maintenance.on).toBe(true);
        const save = await call('POST', '/api/services', { host: 'acme.myrsi.org' }, JSON.stringify({ action: 'request:create', payload: {} }));
        expect(save.status).toBe(503);
        expect(save.body.code).toBe('PLATFORM_CLOSED');
        const status = await call('GET', '/api/status', { host: 'myrsi.org' });
        expect(status.status).toBe(200);
        expect(status.body.state).toBe('closed');
        expect(new Set(h.touched)).toEqual(new Set(['platform_settings', 'organizations', 'roles']));
        expect(h.writes).toEqual([]);
        expect(h.rpcs).toEqual([]);
    }, timeBudget(30_000));

    it('every job the server registers, run while closed: no lease, no table but the settings, no write', async () => {
        // 16.0.6 perf: the jobs that tick more than once an hour are one task, the scheduler's minute (its close is asked once, before
        // its lease); the eleven hourly and daily jobs, the gateway and the catch-up are their own.
        expect(h.cronHandlers.length).toBeGreaterThanOrEqual(12);
        closed('closed');
        cache.invalidate('platform_settings');
        resetCalls();
        for (const run of h.cronHandlers) await run();
        // The one thing a close by the clock starts is the end of every voice join, once, on the catch-up tick under its window's hold
        // (tests/clockCloseEndsVoice.test.ts); no job takes a lease.
        expect(h.rpcs).toEqual(['try_acquire_cron_lock']);
        expect(h.leases).toEqual(['voice-close:win-1']);
        expect(h.writes).toEqual([]);
        expect(new Set(h.touched.filter((t) => t !== 'platform_settings'))).toEqual(new Set());
    }, timeBudget(30_000));

    it('the catch-up tick is the last thing registered: a job the close held runs through its own handler, under its own lease', async () => {
        h.rows = [{ key: 'maintenance_held_jobs', value: ['people_ops_daily'] }];
        cache.invalidate('platform_settings');
        resetCalls();
        await h.cronHandlers[h.cronHandlers.length - 1]();
        expect(h.writes.filter((w) => w.startsWith('delete:platform_settings'))).toHaveLength(1);
        expect(h.leases).toEqual(['people_ops_daily', 'people_ops_daily']);
        expect(h.rpcs).toEqual(['try_acquire_cron_lock', 'release_cron_lock']);
    }, timeBudget(30_000));

    it('with nothing held the tick asks the cached settings and writes nothing', async () => {
        h.rows = [];
        cache.invalidate('platform_settings');
        resetCalls();
        await h.cronHandlers[h.cronHandlers.length - 1]();
        expect(new Set(h.touched)).toEqual(new Set(['platform_settings']));
        expect(h.writes).toEqual([]);
        expect(h.rpcs).toEqual([]);
    }, timeBudget(30_000));

    it('after Open up the same handlers go back to taking their leases', async () => {
        h.rows = [];
        cache.invalidate('platform_settings');
        resetCalls();
        await h.cronHandlers[0]();
        expect(h.rpcs).toContain('try_acquire_cron_lock');
    }, timeBudget(30_000));
});

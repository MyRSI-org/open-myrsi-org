// @vitest-environment node
// The real server.ts behind one proxy: whose address a visitor has, and whom twenty bad requests shut out. A proxy's own address, or
// one on the owner's network, stands for everybody, and shutting it out takes the site down for the whole organisation.
import http from 'node:http';
import net from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { timeBudget } from './helpers/timeBudget';

vi.mock('../lib/platformHealth', async (original) => ({ ...(await original<object>()), probeDatabase: async () => undefined, platformHealth: () => ({ down: false, since: null, checkedAt: null }) }));
vi.mock('../lib/discordGateway/supervisor', async (original) => ({ ...(await original<object>()), gatewaySupervisor: async () => ({ shutdown: async () => undefined }) }));
vi.mock('../lib/db', async (original) => ({
    ...(await original<object>()), getPlatformSettings: async () => ({}), getPlatformSettingsWithOrigin: async () => ({ settings: {}, origin: 'fresh' }), lastKnownMaintenanceSettings: () => ({}),
}));

let port = 0;
let server: http.Server | undefined;
const freePort = () => new Promise<number>((ok, no) => {
    const probe = net.createServer().once('error', no).listen(0, '127.0.0.1', () => { const p = (probe.address() as net.AddressInfo).port; probe.close(() => ok(p)); });
});
/** A visitor as the proxy passes them on; with no address, one who reaches the server without it. */
const ask = (method: string, path: string, forwarded?: string) => new Promise<number>((ok, no) => {
    http.request({ host: '127.0.0.1', port, method, path, headers: { host: 'ops.lyra-rescue.org', ...(forwarded ? { 'x-forwarded-for': forwarded } : {}) } }, (r) => { r.resume().on('end', () => ok(r.statusCode ?? 0)); }).on('error', no).end();
});
const twentyTimes = async (method: string, path: string, forwarded?: string) => { for (let i = 0; i < 22; i++) await ask(method, path, forwarded); };
const shutOut = async (forwarded?: string) => (await ask('GET', '/api/version', forwarded)) === 404;

beforeAll(async () => {
    port = await freePort();
    vi.stubEnv('PORT', String(port)); vi.stubEnv('CRON_DISABLED', '1'); vi.stubEnv('TRUST_CF_PROXY', undefined); vi.stubEnv('TRUST_PROXY_HOPS', '1');
    vi.spyOn(process, 'exit').mockImplementation((() => undefined) as unknown as typeof process.exit);
    const real = http.createServer;
    const made = vi.spyOn(http, 'createServer').mockImplementation(((...args: Parameters<typeof http.createServer>) => { server = real(...args); return server; }) as typeof http.createServer);
    await import('../server');
    made.mockRestore();
    await vi.waitFor(async () => { expect(await ask('GET', '/api/version')).toBe(200); }, { timeout: timeBudget(10_000), interval: 50 });
}, timeBudget(60_000));
afterEach(() => { vi.stubEnv('TRUST_PROXY_HOPS', '1'); });
afterAll(() => { server?.closeAllConnections(); server?.close(); vi.unstubAllEnvs(); });

describe('behind the one proxy the owner named', () => {
    it('a visitor is the address that proxy wrote, not the one they typed before it', async () => {
        await twentyTimes('GET', '/wp-login.php', '198.51.100.99, 203.0.113.7');
        expect(await shutOut('203.0.113.7')).toBe(true);
        expect(await shutOut('192.0.2.1, 203.0.113.7')).toBe(true);
        expect(await shutOut('198.51.100.99')).toBe(false);
        expect(await shutOut('203.0.113.8')).toBe(false);
    });

    it.each([['a path only a scanner asks for', 'GET', '/wp-login.php'], ['pages that are not there', 'GET', '/backup/site.zip'], ['a stray write', 'POST', '/somewhere']])(
        'an address of the owner\'s own network, or this machine, is never shut out: %s', async (_what, method, path) => {
            await twentyTimes(method, path, '10.0.0.4');
            await twentyTimes(method, path);
            expect([await shutOut('10.0.0.4'), await shutOut()]).toEqual([false, false]);
        });

    it('one that was shut out stays so, whatever is in the header and even if the setting is gone', async () => {
        await twentyTimes('GET', '/wp-login.php', '203.0.113.20');
        expect(await shutOut('203.0.113.20')).toBe(true);
        expect(await shutOut('10.0.0.4, 203.0.113.20')).toBe(true);
        vi.stubEnv('TRUST_PROXY_HOPS', undefined);
        expect(await shutOut('203.0.113.20')).toBe(true);
    });

    it.each([['pages that are not there', 'GET', '/backup/site.zip', '203.0.113.31'], ['a stray write', 'POST', '/somewhere', '203.0.113.32']])('a stranger is, for the same: %s', async (_what, method, path, from) => {
        await twentyTimes(method, path, from);
        expect(await shutOut(from)).toBe(true);
    });
});

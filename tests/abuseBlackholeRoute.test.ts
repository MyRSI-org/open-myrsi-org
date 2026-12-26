// @vitest-environment node
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import net from 'node:net';
import { timeBudget } from './helpers/timeBudget';
import { abuseKeyOf, countable404, pageMadeRequest } from '../lib/abuseBlackhole';

// =============================================================================
// The abuse blackhole over the REAL server.ts. A trip answers 404 to everything from an address for five minutes, on every org.
// Any web page could trip it for its visitors with twenty dead addresses of ours as pictures; a request a page made the browser
// send never counts now, nor does an API's 404, and an IPv6 address is kept by its /56 as the limiters keep it. A scanner, which
// sends none of a browser's marks, is caught as before.
// =============================================================================

vi.mock('../lib/log', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/log')>();
    const quiet = (): import('../lib/log').Logger => ({ debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined, child: () => quiet() });
    return { ...actual, log: quiet() };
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
vi.mock('../lib/audit', async (importOriginal) => ({ ...(await importOriginal<object>()), securityAudit: () => undefined }));

let port = 0;
let server: http.Server | undefined;
const priorEnv: Record<string, string | undefined> = { PORT: process.env.PORT, CRON_DISABLED: process.env.CRON_DISABLED, TRUST_CF_PROXY: process.env.TRUST_CF_PROXY };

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

type Marks = Record<string, string>;
function ask(ip: string, path: string, headers: Marks = {}, method = 'GET'): Promise<number> {
    return new Promise((resolve, reject) => {
        const req = http.request({ host: '127.0.0.1', port, method, path, headers: { host: 'org.myrsi.org', 'cf-connecting-ip': ip, ...headers }, agent: false }, (res) => {
            res.resume();
            res.on('end', () => resolve(res.statusCode ?? 0));
        });
        req.on('error', reject);
        req.end();
    });
}
const times = async (n: number, fn: (i: number) => Promise<unknown>) => { for (let i = 0; i < n; i += 1) await fn(i); };
/** Blacked out: the one answer every address of ours gives then, this one's included. */
const blackedOut = async (ip: string) => (await ask(ip, '/api/version')) === 404;

beforeAll(async () => {
    port = await freePort();
    process.env.PORT = String(port);
    process.env.CRON_DISABLED = '1';
    process.env.TRUST_CF_PROXY = '1';
    const realOn = process.on.bind(process);
    const onSpy = vi.spyOn(process, 'on').mockImplementation(((event: string, fn: (...a: unknown[]) => void) =>
        (event === 'SIGTERM' || event === 'SIGINT' ? process : realOn(event, fn))) as typeof process.on);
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
    for (let i = 0; i < 100; i += 1) {
        try { await ask('203.0.113.250', '/api/version'); break; } catch { await new Promise((r) => setTimeout(r, 50)); }
    }
}, timeBudget(60_000));

afterAll(async () => {
    if (server?.listening) await new Promise<void>((resolve) => server?.close(() => resolve()));
    for (const [k, v] of Object.entries(priorEnv)) {
        if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
});

/** Chromium's handshake for `new WebSocket(...)`: a page's Origin, no Sec-Fetch mark, and here a plain GET (no upgrade listener). */
const SOCKET = {
    connection: 'Upgrade', upgrade: 'websocket', origin: 'https://evil.example', pragma: 'no-cache', 'cache-control': 'no-cache',
    'sec-websocket-version': '13', 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==', 'sec-websocket-extensions': 'permessage-deflate; client_max_window_bits',
};
/** Safari's native player asking for a page's film: CoreMedia's own process, so no Sec-Fetch mark and no Origin. */
const PLAYER = {
    'user-agent': 'AppleCoreMedia/1.0.0.21F90 (iPhone; U; CPU OS 17_5_1 like Mac OS X; en_us)', 'x-playback-session-id': '7D0A6B2E-0B0E-4B43-9C9B-3C1B3E3B0D11',
    range: 'bytes=0-1', accept: '*/*', 'accept-encoding': 'identity', 'accept-language': 'en-AU,en;q=0.9', referer: 'https://evil.example/',
};
const PICTURE = { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'no-cors', 'sec-fetch-dest': 'image' };

describe('a scanner is caught', () => {
    it('twenty scanner paths with no browser mark', async () => {
        await times(19, (i) => ask('198.18.0.1', `/wp-${i}`));
        expect(await blackedOut('198.18.0.1')).toBe(false);
        await ask('198.18.0.1', '/.env');
        expect(await blackedOut('198.18.0.1')).toBe(true);
        expect(await ask('198.18.0.1', '/')).toBe(404);
    }, timeBudget(20_000));

    it('twenty of a wordlist that are no scanner path, and twenty stray writes', async () => {
        await times(20, (i) => ask('198.18.0.2', `/backup-${i}.zip`));
        expect(await blackedOut('198.18.0.2')).toBe(true);
        await times(20, () => ask('198.18.0.3', '/login', {}, 'POST'));
        expect(await blackedOut('198.18.0.3')).toBe(true);
    }, timeBudget(20_000));

    it('a person\'s own typing counts, as it did (no page wrote it)', async () => {
        await times(20, (i) => ask('198.18.0.4', `/wp-${i}`, { 'sec-fetch-site': 'none', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', 'sec-fetch-user': '?1' }));
        expect(await blackedOut('198.18.0.4')).toBe(true);
    }, timeBudget(20_000));
});

describe('a page cannot black its visitors out', () => {
    const marks: Array<[string, Marks, string, string]> = [
        ['a picture on another site', PICTURE, 'GET', '/wp-'],
        ['a picture on another org\'s host', { ...PICTURE, 'sec-fetch-site': 'same-site' }, 'GET', '/wp-'],
        ['a picture in a page of the org\'s own', { ...PICTURE, 'sec-fetch-site': 'same-origin' }, 'GET', '/wp-'],
        ['a script whose file is gone', { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'no-cors', 'sec-fetch-dest': 'script' }, 'GET', '/gone.zip?'],
        ['a frame', { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'iframe' }, 'GET', '/wp-'],
        ['a window on another org host', { 'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' }, 'GET', '/wp-'],
        ['a window our own page drives', { 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' }, 'GET', '/wp-'],
        ['a window another site drives', { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' }, 'GET', '/wp-'],
        ['a fetch another site makes', { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'no-cors', 'sec-fetch-dest': 'empty' }, 'POST', '/x'],
        ['a form another site sends', { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' }, 'POST', '/x'],
        ['a mark with no site beside it', { 'sec-fetch-dest': 'image' }, 'GET', '/wp-'],
        ['a socket another site opens', SOCKET, 'GET', '/wp-'],
        ['a socket to an address that is no scanner path', SOCKET, 'GET', '/dead.zip?'],
        ['a film the Safari media player asks for', PLAYER, 'GET', '/wp-'],
        ['a playlist segment that is no scanner path', PLAYER, 'GET', '/dead.zip?'],
        ['a player known by its playback session alone', { 'x-playback-session-id': PLAYER['x-playback-session-id'] }, 'GET', '/wp-'],
        ['a player known by its name alone', { 'user-agent': PLAYER['user-agent'] }, 'GET', '/dead.zip?'],
        ['a report the browser posts for a page', { origin: 'https://evil.example', 'content-type': 'application/reports+json' }, 'POST', '/x'],
        ['a page with no origin of its own (a sandboxed frame)', { origin: 'null' }, 'POST', '/x'],
    ];
    it.each(marks.map((m, i) => [...m, i] as const))('%s', async (_name, headers, method, path, i) => {
        const ip = `198.18.1.${i + 1}`;
        await times(25, (n) => ask(ip, `${path}${n}`, headers, method));
        expect(await blackedOut(ip)).toBe(false);
        // The same address's own scanning is still its own.
        await times(20, (n) => ask(ip, `/wp-${n}`));
        expect(await blackedOut(ip)).toBe(true);
    }, timeBudget(20_000));

    it('an API\'s 404 never counts, whoever asked', async () => {
        await times(25, async (n) => expect(await ask('198.18.2.1', `/api/nothing-${n}?x=1`, {}, 'PUT')).toBe(404));
        await times(25, async (n) => expect(await ask('198.18.2.1', `/api/nothing-${n}.json`)).toBe(404));
        expect(await blackedOut('198.18.2.1')).toBe(false);
    }, timeBudget(20_000));

    // The catch-alls read an API path as lib/abuseBlackhole.ts does (any case, bare /api), so /API/... and /api are the JSON
    // 404, never the app page or the stray-navigation 303.
    it('an /api path in any case, and bare /api, is the JSON 404 for every verb', async () => {
        const answer = (path: string, method: string) => new Promise<{ status: number; type: string; location: string | undefined }>((resolve, reject) => {
            const req = http.request({ host: '127.0.0.1', port, method, path, headers: { host: 'org.myrsi.org', 'cf-connecting-ip': '198.18.2.9' }, agent: false }, (res) => {
                res.resume();
                res.on('end', () => resolve({ status: res.statusCode ?? 0, type: String(res.headers['content-type'] ?? ''), location: res.headers.location }));
            });
            req.on('error', reject);
            req.end();
        });
        for (const path of ['/API/nope', '/Api/query-x', '/api']) {
            for (const method of ['GET', 'POST']) {
                const a = await answer(path, method);
                expect({ path, method, status: a.status, json: a.type.startsWith('application/json'), location: a.location })
                    .toEqual({ path, method, status: 404, json: true, location: undefined });
            }
        }
    }, timeBudget(20_000));
});

describe('an IPv6 holder is one', () => {
    it('is caught across its /56, and the next /56 is not', async () => {
        await times(20, (n) => ask(`2001:db8:1:1${n.toString(16).padStart(2, '0')}::${n + 1}`, `/wp-${n}`));
        expect(await blackedOut('2001:db8:1:1ff::9')).toBe(true);
        expect(await blackedOut('2001:db8:1:200::9')).toBe(false);
        expect(abuseKeyOf('2001:db8:1:1ff::9')).toBe(abuseKeyOf('2001:db8:1:100::1'));
        expect(abuseKeyOf('::ffff:203.0.113.7')).toBe(abuseKeyOf('203.0.113.7'));
        expect(abuseKeyOf('unknown')).toBe('unknown');
    }, timeBudget(20_000));
});

describe('the rules alone', () => {
    it('a mark that is not a browser\'s is none', () => {
        expect(pageMadeRequest({})).toBe(false);
        expect(pageMadeRequest({ 'sec-fetch-site': 'elsewhere' })).toBe(false);
        expect(pageMadeRequest({ 'sec-fetch-site': 'none' })).toBe(false);
        expect(pageMadeRequest({ 'sec-fetch-site': 'none', 'sec-fetch-dest': 'empty' })).toBe(true);
        expect(pageMadeRequest({ 'sec-fetch-site': ' Cross-Site ' })).toBe(true);
    });

    it('a socket\'s key, its upgrade and an Origin are each enough alone; another upgrade and an empty Origin are none', () => {
        expect(pageMadeRequest({ 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==' })).toBe(true);
        expect(pageMadeRequest({ upgrade: ' WebSocket ' })).toBe(true);
        expect(pageMadeRequest({ origin: 'https://evil.example' })).toBe(true);
        expect(pageMadeRequest({ origin: 'null' })).toBe(true);
        expect(pageMadeRequest({ upgrade: 'h2c' })).toBe(false);
        expect(pageMadeRequest({ origin: '' })).toBe(false);
    });

    it('the playback session and the name of a media player are each enough alone; a name inside another, and an empty session, are none', () => {
        expect(pageMadeRequest({ 'x-playback-session-id': '7D0A6B2E-0B0E-4B43-9C9B-3C1B3E3B0D11' })).toBe(true);
        expect(pageMadeRequest({ 'user-agent': 'AppleCoreMedia/1.0.0.23A344 (Macintosh; U; Intel Mac OS X 14_0; en_us)' })).toBe(true);
        expect(pageMadeRequest({ 'user-agent': ' applecoremedia/1.0' })).toBe(true);
        expect(pageMadeRequest({ 'x-playback-session-id': '' })).toBe(false);
        expect(pageMadeRequest({ 'user-agent': 'AppleCoreMediaScanner 1.0' })).toBe(false);
        expect(pageMadeRequest({ 'user-agent': 'scanner (like AppleCoreMedia/1.0)' })).toBe(false);
        expect(pageMadeRequest({ 'user-agent': 'curl/8.9.1' })).toBe(false);
    });

    it('what a 404 counts for', () => {
        for (const path of ['/backup', '/admin/x', '/apixyz', '/x.zip']) expect(countable404(path)).toBe(true);
        for (const path of ['/api', '/api/', '/api/query', '/API/x', '/assets/x', '/x.js', '/icon.SVG']) expect(countable404(path)).toBe(false);
    });
});

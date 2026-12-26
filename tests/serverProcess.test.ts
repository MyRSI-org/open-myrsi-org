// @vitest-environment node
import { describe, it, expect, vi, beforeAll, afterAll, type MockInstance } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { createHmac } from 'node:crypto';
import { timeBudget } from './helpers/timeBudget';
vi.mock('../lib/platformHealth', async (importOriginal) => ({
    ...(await importOriginal<object>()),
    probeDatabase: async () => undefined,
    platformHealth: () => ({ down: false, since: null, checkedAt: null }),
}));
vi.mock('../lib/discordGateway/supervisor', async (importOriginal) => ({
    ...(await importOriginal<object>()),
    gatewaySupervisor: async () => ({ shutdown: async () => undefined }),
}));
vi.mock('../lib/db', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db')>()),
    getPlatformSettings: async () => ({}),
    getPlatformSettingsWithOrigin: async () => ({ settings: {}, origin: 'fresh' }),
    lastKnownMaintenanceSettings: () => ({}),
}));

let port = 0;
let server: http.Server | undefined;
let sigterm: (() => void) | undefined;
let exit: MockInstance<typeof process.exit>;
let signToken: typeof import('../lib/auth').signToken;
let serverModule: typeof import('../server') | undefined;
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

let caller = 0;
function send(method: string, path: string, headers: Record<string, string> = {}, body?: string): Promise<{ status: number; headers: http.IncomingHttpHeaders; text: string }> {
    return new Promise((resolve, reject) => {
        const req = http.request({
            host: '127.0.0.1', port, method, path, agent: new http.Agent({ keepAlive: true, maxSockets: 1 }),
            headers: {
                host: 'live.myrsi.org', 'cf-connecting-ip': `203.0.113.${++caller}`,
                ...(body === undefined ? {} : { 'content-length': String(Buffer.byteLength(body)) }), ...headers,
            },
        }, (res) => {
            let text = '';
            res.setEncoding('utf8');
            res.on('data', (chunk: string) => { text += chunk; });
            res.on('end', () => { resolve({ status: res.statusCode ?? 0, headers: res.headers, text }); req.destroy(); });
        });
        req.on('error', reject);
        req.end(body);
    });
}

const json = (kb: number) => JSON.stringify({ action: 'system:nope', payload: { text: 'a'.repeat(kb * 1024) } });
const save = (kb: number, headers: Record<string, string>) => send('POST', '/api/services', { 'content-type': 'application/json', ...headers }, json(kb));
const form = (kb: number, headers: Record<string, string>) => send('POST', '/api/services', { 'content-type': 'application/x-www-form-urlencoded', ...headers }, `action=system%3Anope&text=${'a'.repeat(kb * 1024)}`);

/** A token whose payload and signature are ours to choose; the key is the test server's own. */
function signed(payload: Record<string, unknown>, key = process.env.JWT_SECRET ?? ''): string {
    // Every session token names its member's row; a case that is about something else carries one.
    const data = Buffer.from(JSON.stringify({ memberCreatedAt: '2026-01-01T00:00:00+00:00', ...payload })).toString('base64');
    return `${data}.${createHmac('sha256', key).update(data).digest('hex')}`;
}
const cookie = (token: string, name = '__Host-myrsi_session') => ({ cookie: `other=1; ${name}=${encodeURIComponent(token)}` });

beforeAll(async () => {
    port = await freePort();
    process.env.PORT = String(port);
    process.env.CRON_DISABLED = '1';
    process.env.TRUST_CF_PROXY = '1';
    exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as unknown as typeof process.exit);
    const realOn = process.on.bind(process);
    const onSpy = vi.spyOn(process, 'on').mockImplementation(((event: string, fn: (...a: unknown[]) => void) => (
        event === 'SIGTERM' ? ((sigterm = fn as () => void), process) : event === 'SIGINT' ? process : realOn(event, fn))) as typeof process.on);
    const realCreate = http.createServer;
    const spy = vi.spyOn(http, 'createServer').mockImplementation(((...args: Parameters<typeof http.createServer>) => {
        server = realCreate(...args);
        return server;
    }) as typeof http.createServer);
    try {
        serverModule = await import('../server');
    } finally {
        spy.mockRestore();
        onSpy.mockRestore();
    }
    ({ signToken } = await import('../lib/auth'));
    for (let i = 0; i < 100; i++) {
        try { await send('GET', '/api/version'); break; } catch { await new Promise((r) => setTimeout(r, 50)); }
    }
}, timeBudget(60_000));

afterAll(async () => {
    server?.closeAllConnections();
    if (server?.listening) await new Promise<void>((resolve) => server?.close(() => resolve()));
    for (const [k, v] of Object.entries(priorEnv)) {
        if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
});

describe('the large body parser', () => {
    it('is earned by a valid session cookie alone, under either of its names, for a JSON body and a form', async () => {
        const token = signToken({ userId: 1, memberCreatedAt: '2026-01-01T00:00:00+00:00' });
        for (const name of ['__Host-myrsi_session', 'myrsi_session']) {
            expect((await save(100, cookie(token, name))).status).not.toBe(413);
        }
        // A form is refused before any parser, whatever it carries (lib/jsonOnly.ts).
        expect((await form(100, cookie(token))).status).toBe(415);
    });

    it('is never earned by the header (16.0.6: a session is the cookie alone), and the cookie earns it beside a header', async () => {
        const token = signToken({ userId: 1, memberCreatedAt: '2026-01-01T00:00:00+00:00' });
        expect((await save(100, { authorization: `Bearer ${token}` })).status).toBe(413);
        expect((await save(100, { authorization: `Bearer ${token}`, ...cookie('junk') })).status).toBe(413);
        expect((await save(100, { authorization: 'Bearer junk', ...cookie(token) })).status).not.toBe(413);
    });

    it('is not earned without a valid token: none, junk, a forged signature, an expired one, another purpose, another cookie', async () => {
        const live = Date.now() + 3_600_000;
        const refused: Array<Record<string, string>> = [
            {},
            { authorization: 'Bearer junk' },
            cookie('junk'),
            cookie(''),
            cookie(signed({ userId: 1, exp: live }, 'another-key-another-key-another-key-another')),
            cookie(signed({ userId: 1, exp: Date.now() - 1_000 })),
            cookie(signed({ userId: 1, exp: live, purpose: 'admin_setup' })),
            cookie(signToken({ userId: 1, memberCreatedAt: '2026-01-01T00:00:00+00:00' }), 'portal_session'),
        ];
        for (const headers of refused) {
            expect((await save(100, headers)).status, JSON.stringify(headers).slice(0, 60)).toBe(413);
            expect((await form(100, headers)).status).toBe(415);
        }
        // The control: the same signer, a token that is live, gets through.
        expect((await save(100, cookie(signed({ userId: 1, exp: live })))).status).not.toBe(413);
    });

    it('keeps its own ceiling, and the small parser keeps its own for everybody', async () => {
        expect((await save(11 * 1024, cookie(signToken({ userId: 1, memberCreatedAt: '2026-01-01T00:00:00+00:00' })))).status).toBe(413);
        expect((await save(50, {})).status).not.toBe(413);
        // A path with a smaller parser of its own is first, session or none.
        expect((await send('POST', '/api/realtime-health', { 'content-type': 'application/json', ...cookie(signToken({ userId: 1, memberCreatedAt: '2026-01-01T00:00:00+00:00' })) }, JSON.stringify({ a: 'a'.repeat(4096) }))).status).toBe(413);
    });
});

// The 413 names the limit that applied; no global form parser; the two log maps bounded and keyed per /56.
describe('an oversize body', () => {
    const said = (r: { text: string }) => (JSON.parse(r.text) as { message?: string }).message;
    it("is refused in words naming its door's limit", async () => {
        expect(said(await save(100, {}))).toBe('Request body too large. This request may carry at most 64 kB.');
        expect(said(await save(5 * 1024, cookie(signToken({ userId: 1, memberCreatedAt: '2026-01-01T00:00:00+00:00' }))))).toBe('Request body too large. This request may carry at most 4 MB.');
        const health = await send('POST', '/api/realtime-health', { 'content-type': 'application/json' }, JSON.stringify({ a: 'a'.repeat(4096) }));
        expect([health.status, said(health)]).toEqual([413, 'Request body too large. This request may carry at most 2 kB.']);
    });
});

describe('the form parsers', () => {
    const formOf = (kb: number) => `channel=org&status=CHANNEL_ERROR&pad=${'a'.repeat(kb * 1024)}`;
    const formHeaders = { 'content-type': 'application/x-www-form-urlencoded' };
    it('no global one is mounted: an oversize form to a door that reads none is never read', async () => {
        expect((await send('POST', '/members/roster', formHeaders, formOf(100))).status).not.toBe(413);
    });
    it('the two route-level ones still read a form, each to its own cap', async () => {
        const health = await send('POST', '/api/realtime-health', formHeaders, formOf(3));
        expect([health.status, (JSON.parse(health.text) as { message: string }).message]).toEqual([413, 'Request body too large. This request may carry at most 2 kB.']);
        expect((await send('POST', '/api/realtime-health', formHeaders, formOf(1))).status).toBe(204);
        const csp = await send('POST', '/api/csp-report', formHeaders, formOf(20));
        expect([csp.status, (JSON.parse(csp.text) as { message: string }).message]).toEqual([413, 'Request body too large. This request may carry at most 16 kB.']);
        expect((await send('POST', '/api/csp-report', formHeaders, formOf(8))).status).toBe(204);
    });
});

describe('the scanner and recovery log maps', () => {
    it('each stays at or under its cap after 10,001 distinct addresses', () => {
        const { logDue, logDedupeMaps, LOG_DEDUPE_MAX } = serverModule!;
        expect(LOG_DEDUPE_MAX).toBe(10_000);
        for (const map of [logDedupeMaps.scanner, logDedupeMaps.recovery]) {
            map.clear();
            const now = Date.now();
            for (let i = 0; i <= LOG_DEDUPE_MAX; i++) logDue(map, `10.${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255}`, now);
            expect(map.size).toBeLessThanOrEqual(LOG_DEDUPE_MAX);
            map.clear();
        }
    });
    it('two IPv6 addresses in one /56 share one entry, at the real doors', async () => {
        const { logDedupeMaps } = serverModule!;
        logDedupeMaps.scanner.clear();
        logDedupeMaps.recovery.clear();
        for (const ip of ['2001:db8:1:100::1', '2001:db8:1:1ff::2']) {
            expect((await send('GET', '/wp-login.php', { 'cf-connecting-ip': ip })).status).toBe(404);
            await send('POST', '/members/roster', { 'cf-connecting-ip': ip });
        }
        expect([logDedupeMaps.scanner.size, logDedupeMaps.recovery.size]).toEqual([1, 1]);
        await send('GET', '/wp-login.php', { 'cf-connecting-ip': '2001:db8:1:200::1' });
        expect(logDedupeMaps.scanner.size).toBe(2);
    });
});

describe('a POST to the dispatcher that names no action', () => {
    it('a JSON POST with no body, and one whose body is [], answer 400 (never the destructure\'s 500)', async () => {
        expect((await send('POST', '/api/services', { 'content-type': 'application/json' })).status).toBe(400);
        expect((await send('POST', '/api/services', { 'content-type': 'application/json' }, '[]')).status).toBe(400);
        expect((await send('POST', '/api/services', { 'content-type': 'application/json' }, '{"payload":{}}')).status).toBe(400);
    });
});

// A body the strict parser refuses is answered in JSON words, never Express's HTML page with its SyntaxError, and nothing of
// the body reaches a console or log line.
describe('a body that is not JSON', () => {
    it('answers 400 in words for `{`, `"x"` and `null`, with no HTML, no SyntaxError and no log of the body', async () => {
        const logger = (await import('../lib/log')).log as unknown as Record<string, (...a: unknown[]) => unknown>;
        const spies = [
            ...(['error', 'warn', 'log', 'info', 'debug'] as const).map((m) => vi.spyOn(console, m)),
            ...(['error', 'warn', 'info', 'debug'] as const).filter((m) => typeof logger[m] === 'function').map((m) => vi.spyOn(logger, m)),
        ];
        try {
            for (const body of ['{"zq7marker":', '"zq7marker"', 'null']) {
                const r = await send('POST', '/api/services', { 'content-type': 'application/json' }, body);
                expect(r.status).toBe(400);
                expect(r.headers['content-type']).toMatch(/application\/json/);
                expect(JSON.parse(r.text)).toEqual({ success: false, message: 'The request body is not valid JSON.' });
                expect(r.text).not.toMatch(/SyntaxError|<html|<pre/i);
            }
            const charset = await send('POST', '/api/services', { 'content-type': 'application/json; charset=koi8-r' }, '{"zq7marker":1}');
            expect([charset.status, (JSON.parse(charset.text) as { message: string }).message])
                .toEqual([415, 'The request body is in a character set this server does not read. Send it as UTF-8.']);
            const encoding = await send('POST', '/api/services', { 'content-type': 'application/json', 'content-encoding': 'zq7' }, '{"zq7marker":1}');
            expect([encoding.status, (JSON.parse(encoding.text) as { message: string }).message])
                .toEqual([415, 'The request body is in an encoding this server does not read.']);
            for (const spy of spies) expect(JSON.stringify(spy.mock.calls)).not.toContain('zq7marker');
        } finally {
            for (const spy of spies) spy.mockRestore();
        }
    });
});

// The headers on every answer, the last error handler's JSON words, an unknown /api path's JSON 404.
describe('every answer', () => {
    const headersOf = (r: { headers: http.IncomingHttpHeaders }) => ({
        csp: /default-src 'self'/.test(String(r.headers['content-security-policy'] ?? '')),
        frame: r.headers['x-frame-options'], sniff: r.headers['x-content-type-options'],
    });
    const ours = { csp: true, frame: 'DENY', sniff: 'nosniff' };

    it('carries the security headers, the early refusals, the signed doors and the parser refusals too', async () => {
        const answers = [
            await send('GET', '/wp-login.php'),
            await send('POST', '/api/discord/interactions/not-an-org', { 'content-type': 'application/json' }, '{}'),
            await send('POST', '/api/services', { 'content-type': 'text/plain' }, 'x'),
            await send('POST', '/api/services', { 'content-type': 'application/json' }, '{'),
        ];
        expect(answers.map((r) => r.status)).toEqual([404, 401, 415, 400]);
        for (const r of answers) expect(headersOf(r)).toEqual(ours);
    });

    it('an error nothing else answers is JSON words: no HTML page, no stack, the headers kept', async () => {
        for (const path of ['/%E0%A4%A', '/requests/%zz']) {
            const r = await send('GET', path);
            expect(r.status).toBe(400);
            expect(r.headers['content-type']).toMatch(/application\/json/);
            expect(JSON.parse(r.text)).toEqual({ success: false, message: 'The request could not be read.' });
            expect(r.text).not.toMatch(/<html|<pre|URIError|at /i);
            expect(headersOf(r)).toEqual(ours);
        }
    });

    it('an /api path no route answers is a JSON 404 for every verb, never the app page', async () => {
        for (const [method, path] of [['GET', '/api/cron_reminders'], ['GET', '/api/debug?x=1'], ['POST', '/api/debug']]) {
            const r = await send(method, path, method === 'POST' ? { 'content-type': 'application/json' } : {}, method === 'POST' ? '{}' : undefined);
            expect([r.status, r.headers['content-type']?.split(';')[0], r.text]).toEqual([404, 'application/json', '{"error":"not_found"}']);
        }
    });
});

describe('static files', () => {
    it('are looked for on disk under any path but /api/', async () => {
        const asked: string[] = [];
        const realStat = fs.stat;
        const spy = vi.spyOn(fs, 'stat').mockImplementation(((p: fs.PathLike, ...rest: unknown[]) => {
            asked.push(String(p).replace(/\\/g, '/'));
            return (realStat as unknown as (...a: unknown[]) => void)(p, ...rest);
        }) as unknown as typeof fs.stat);
        try {
            await send('GET', '/assets/nothing-here.js');
            expect(asked.some((p) => p.endsWith('/dist/assets/nothing-here.js'))).toBe(true);
            asked.length = 0;
            await send('GET', '/api/version');
            await send('GET', '/api/query?target=nope');
            expect(asked.filter((p) => p.includes('/dist/'))).toEqual([]);
        } finally {
            spy.mockRestore();
        }
    });
});

// The /media CORS and CORP wildcard was set on the path, so a /media address matching no file fell through to the page with
// ACAO *. It is set on a file actually served from media/, and the rest of /media is a 404.
describe('the media folder', () => {
    it('a /media address that matches no file is a 404 with the same-site headers, never the page under ACAO *', async () => {
        for (const path of ['/media/nothing-here', '/media/x', '/media/']) {
            const r = await send('GET', path);
            expect(r.status).toBe(404);
            expect(r.headers['access-control-allow-origin']).toBeUndefined();
            expect(r.headers['cross-origin-resource-policy']).toBe('same-site');
            expect(r.text).not.toMatch(/<html/i);
        }
    });

    it('a file served from media/ is readable cross-origin; any other static file and the page are not', async () => {
        const { staticFileHeaders } = await import('../lib/staticHeaders');
        const headersFor = (file: string) => {
            const set: Record<string, string> = {};
            staticFileHeaders('/srv/app/dist')({ setHeader: (k: string, v: string) => { set[k.toLowerCase()] = v; } } as never, file);
            return set;
        };
        expect(headersFor('/srv/app/dist/media/rank-1.png')).toMatchObject({ 'access-control-allow-origin': '*', 'cross-origin-resource-policy': 'cross-origin', 'cache-control': 'public, max-age=3600' });
        for (const file of ['/srv/app/dist/icon.svg', '/srv/app/dist/assets/index-abc.js', '/srv/app/dist/index.html', '/srv/app/dist/media-extra/x.png', '/srv/app/dist/assets/media/x.png']) {
            expect(headersFor(file)['access-control-allow-origin']).toBeUndefined();
        }
        expect(headersFor('/srv/app/dist/index.html')['cache-control']).toBe('no-cache, no-store, must-revalidate');
        expect(headersFor('/srv/app/dist/assets/index-abc.js')['cache-control']).toBe('public, max-age=31536000, immutable');
    });
});

describe('an idle connection', () => {
    const held: net.Socket[] = [];
    const posts: Array<() => void> = [];

    it("is held past the proxy's own 90 s, and says so", async () => {
        const r = await send('GET', '/api/version');
        const seconds = Number(/timeout=(\d+)/.exec(String(r.headers['keep-alive']))?.[1]);
        expect(seconds).toBeGreaterThan(90);
        expect(server?.headersTimeout).toBe(20_000);
        expect(server?.requestTimeout).toBe(60_000);
    });

    // Last in the file, the two of them: the server is closed after them.
    it('is not held that long once the process is draining, so the close is not left waiting on it', async () => {
        const { startPost } = await import('../lib/startedPosts');
        const post = (what: string): void => { startPost(what, new Promise<void>((resolve) => { posts.push(resolve); })); };
        post('out when told to stop');
        const body = json(1);
        server?.on('connection', (s) => { held.push(s); });
        await new Promise<void>((resolve, reject) => {
            const req = http.request({
                host: '127.0.0.1', port, method: 'POST', path: '/api/services', agent: new http.Agent({ keepAlive: true }),
                headers: { host: 'live.myrsi.org', 'cf-connecting-ip': '203.0.113.250', 'content-type': 'application/json', 'content-length': String(body.length) },
            }, (res) => { res.resume(); res.on('end', () => resolve()); });
            req.on('error', reject);
            req.write(body.slice(0, 10));
            setTimeout(() => { sigterm?.(); post('started while draining'); req.end(body.slice(10)); }, 100);
        });
        // The idle time Node set on the connection once it had answered: its 5 s and its own 1 s of grace.
        await vi.waitFor(() => { expect(held[0]?.timeout ?? 0).toBeGreaterThan(0); });
        expect(held).toHaveLength(1);
        expect(held[0].timeout).toBeLessThanOrEqual(6_000);
    });

    it('and the exit waits for the posts still out, the one started while draining included', async () => {
        const closed = new Promise<void>((resolve) => { server?.once('close', () => resolve()); });
        held[0].destroy();
        await closed;
        const turn = () => new Promise((r) => { setTimeout(r, 50); });
        await turn();
        expect(exit).not.toHaveBeenCalled();
        posts[0]();
        await turn();
        expect(exit).not.toHaveBeenCalled();
        posts[1]();
        await vi.waitFor(() => { expect(exit).toHaveBeenCalledWith(0); });
        expect(exit).toHaveBeenCalledTimes(1);
    });
});

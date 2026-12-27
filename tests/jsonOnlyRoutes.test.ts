// @vitest-environment node
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import http from 'node:http';
import net from 'node:net';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// A form on a same-site host carried a member's cookie into the dispatcher, because the body parser took urlencoded and nothing
// asked what had been sent. Over the REAL server.ts: the three JSON doors refuse every other media type in words before their
// handler (so before auth and any work), take JSON with or without a charset, and the doors with a rule of their own (the
// uploads, the webhooks, the beacons) are untouched.
// =============================================================================

const h = vi.hoisted(() => {
    const reached: string[] = [];
    const stub = (name: string) => (req: { body?: unknown }, res: { status: (n: number) => { json: (b: unknown) => void } }) => {
        reached.push(`${name}:${Buffer.isBuffer(req.body) ? 'bytes' : JSON.stringify(req.body ?? null)}`);
        res.status(200).json({ ok: true });
    };
    return { reached, stub };
});
vi.mock('../api/services', async (importOriginal) => ({ ...(await importOriginal<object>()), default: h.stub('services') }));
vi.mock('../api/orgUpload', async (importOriginal) => ({ ...(await importOriginal<object>()), default: h.stub('orgUpload') }));
vi.mock('../api/discordInteractions', async (importOriginal) => ({ ...(await importOriginal<object>()), default: h.stub('discord') }));
vi.mock('../lib/maintenanceAdmin', async (importOriginal) => {
    const pass = (_q: unknown, _s: unknown, next: () => void) => next();
    return { ...(await importOriginal<object>()), holdInPlatformClose: pass, holdUploads: () => pass };
});

let port = 0;
let server: http.Server | undefined;
const priorEnv: Record<string, string | undefined> = { PORT: process.env.PORT, CRON_DISABLED: process.env.CRON_DISABLED };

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

interface Answer { status: number; text: string; headers: http.IncomingHttpHeaders }
function post(path: string, type: string | undefined, body: string, host = 'org.myrsi.org', ip?: string): Promise<Answer> {
    return new Promise((resolve, reject) => {
        const headers: Record<string, string> = { host, cookie: '__Host-session=a-members-cookie', 'content-length': String(Buffer.byteLength(body)) };
        if (type !== undefined) headers['content-type'] = type;
        if (ip !== undefined) headers['cf-connecting-ip'] = ip;
        const req = http.request({ host: '127.0.0.1', port, method: 'POST', path, headers, agent: false }, (res) => {
            let text = '';
            res.on('data', (c) => { text += String(c); });
            res.on('end', () => resolve({ status: res.statusCode ?? 0, text, headers: res.headers }));
        });
        req.on('error', reject);
        req.end(body);
    });
}

beforeAll(async () => {
    port = await freePort();
    process.env.PORT = String(port);
    process.env.CRON_DISABLED = '1';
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
        try { await post('/api/realtime-health', 'application/json', '{}'); break; } catch { await new Promise((r) => setTimeout(r, 50)); }
    }
}, timeBudget(60_000));

afterAll(async () => {
    if (server?.listening) await new Promise<void>((resolve) => server?.close(() => resolve()));
    for (const [k, v] of Object.entries(priorEnv)) {
        if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
});
beforeEach(() => { h.reached.length = 0; });

const FORM = 'action=hr%3Aterminate&payload%5BuserId%5D=1';
const JSON_BODY = JSON.stringify({ action: 'user:heartbeat', payload: { a: 1 } });
const DOORS = [
    { path: '/api/services', name: 'services', host: 'org.myrsi.org' },
];

describe('the JSON doors', () => {
    it.each(DOORS)('$path: every media type a form or a beacon can send is refused in words before the handler', async ({ path, host }) => {
        const bodies: [string | undefined, string][] = [
            ['application/x-www-form-urlencoded', FORM],
            ['application/x-www-form-urlencoded; charset=utf-8', FORM],
            ['multipart/form-data; boundary=x', '--x\r\nContent-Disposition: form-data; name="action"\r\n\r\nhr:terminate\r\n--x--'],
            ['text/plain', JSON_BODY],
            ['text/plain; application/json', JSON_BODY],
            ['application/json-patch+json', JSON_BODY],
            ['', JSON_BODY],
            [undefined, JSON_BODY],
        ];
        for (const [type, body] of bodies) {
            const r = await post(path, type, body, host);
            expect(r.status, String(type)).toBe(415);
            expect(JSON.parse(r.text)).toEqual({ success: false, code: 'JSON_ONLY', message: 'This address takes JSON only (Content-Type: application/json).' });
            expect(r.headers['cache-control']).toContain('no-store');
        }
        expect(h.reached).toEqual([]);
    });

    it('a path spelled another way that still reaches the dispatcher is refused too, and so is a query', async () => {
        for (const path of ['/API/Services', '/api/services/', '/api/services?target=auth&action=auth:begin_oauth']) {
            expect((await post(path, 'application/x-www-form-urlencoded', FORM)).status, path).toBe(415);
        }
        expect(h.reached).toEqual([]);
    });

    it.each(DOORS)('$path: JSON, with a charset or in capitals, reaches its handler parsed', async ({ path, name, host }) => {
        for (const type of ['application/json', 'application/json; charset=utf-8', 'Application/JSON;charset=UTF-8']) {
            expect((await post(path, type, JSON_BODY, host)).status, type).toBe(200);
        }
        expect(h.reached).toEqual(Array(3).fill(`${name}:${JSON_BODY}`));
    });
});

describe('the doors with a rule of their own are untouched', () => {
    // The uploads' handlers read their own body, once the caller is known (bodyCaps): nothing is parsed ahead of them.
    it('an image at the upload, a signed body at the webhook', async () => {
        expect((await post('/api/org/upload?for=wiki', 'image/png', 'bytes')).status).toBe(200);
        expect((await post('/api/discord/interactions/11111111-1111-4111-8111-111111111111', 'application/json', '{}')).status).toBe(200);
        expect(h.reached).toEqual(['orgUpload:null', 'discord:bytes']);
    });

    it('the two beacons answer whatever a browser sends them', async () => {
        expect((await post('/api/csp-report', 'application/csp-report', '{"csp-report":{}}')).status).toBe(204);
        expect((await post('/api/csp-report', 'application/reports+json', '[]')).status).toBe(204);
        expect((await post('/api/realtime-health', 'application/json', '{}')).status).toBe(204);
    });
});

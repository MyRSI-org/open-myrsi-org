// @vitest-environment node
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import net from 'node:net';
import { timeBudget } from './helpers/timeBudget';
import { BOT_APP, BOT_GUILD, BOT_ORG, botTestKey, signedBody } from './helpers/discordInteraction';
import { providerDoor } from '../lib/abuseBlackhole';

// =============================================================================
// The early gate's abuse blackhole over the REAL server.ts, against the providers' own doors. A trip is kept on the address alone, and Stripe and
// Discord deliver every org's from a few shared addresses. A stranger who saves a scanner path as their own webhook endpoint (Stripe POSTs every event
// there) or as their application's interactions URL (Discord's endpoint check, twice a save) makes the provider trip it. Then every org's Stripe events
// and bot deliveries from that address met 404 for five minutes. Both doors now pass a blocked address: each proves its sender with a signature and
// holds its own limiter. Everything else from the address stays 404, and its scanner paths still count.
// =============================================================================

const h = vi.hoisted(() => {
    const prior = { STRIPE_WEBHOOK_SECRET: process.env.STRIPE_WEBHOOK_SECRET, STRIPE_SECRET_KEY: process.env.STRIPE_SECRET_KEY };
    process.env.STRIPE_WEBHOOK_SECRET = 'whsec_provider_doors_blackhole';
    process.env.STRIPE_SECRET_KEY = 'sk_test_provider_doors_blackhole';
    return { prior, link: null as null | Record<string, unknown> };
});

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
vi.mock('../lib/commsBot/link', () => ({
    readInteractionLink: async (org: string) => (org === BOT_ORG ? h.link : null),
    forgetInteractionLink: () => undefined,
}));
// The webhook's store: the event's hold is taken, the event is new, its marker is written and the hold let go.
vi.mock('../lib/db', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db')>();
    const chain = (): Record<string, unknown> => {
        const b: Record<string, unknown> = {};
        for (const k of ['select', 'eq', 'delete']) b[k] = () => b;
        b.maybeSingle = async () => ({ data: null, error: null });
        b.insert = async () => ({ error: null });
        b.then = (resolve: (v: unknown) => unknown) => Promise.resolve(resolve({ error: null }));
        return b;
    };
    return { ...actual, getPlatformSettings: async () => ({}), supabase: { rpc: async () => ({ data: true, error: null }), from: () => chain() } };
});

const KEY = botTestKey();
const STRANGER = botTestKey();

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

type Reply = { status: number; text: string };
function ask(ip: string, method: string, path: string, headers: Record<string, string> = {}, body?: Buffer | string): Promise<Reply> {
    return new Promise((resolve, reject) => {
        const req = http.request({ host: '127.0.0.1', port, method, path, headers: { host: 'org.myrsi.org', 'cf-connecting-ip': ip, ...headers }, agent: false }, (res) => {
            let text = '';
            res.on('data', (c: Buffer) => { text += c; });
            res.on('end', () => resolve({ status: res.statusCode ?? 0, text }));
        });
        req.on('error', reject);
        req.end(body);
    });
}
const blackedOut = async (ip: string) => (await ask(ip, 'GET', '/api/version')).status === 404;

/** Discord's PING for an application, signed with `key`; `flip` spoils the signature, as Discord's endpoint check does on purpose. */
function ping(key = KEY, applicationId = BOT_APP, flip = false) {
    const s = signedBody(key, JSON.stringify({ id: '400000000000000999', type: 1, application_id: applicationId, token: 'x' }));
    const sig = flip ? s.headers['x-signature-ed25519'].replace(/^./, (c) => (c === 'a' ? 'b' : 'a')) : s.headers['x-signature-ed25519'];
    return { headers: { ...s.headers, 'x-signature-ed25519': sig, 'user-agent': 'Discord-Interactions/1.0 (+https://discord.com)' }, raw: s.raw };
}
const PING_PATH = `/api/discord/interactions/${BOT_ORG}`;
const genuinePing = async (ip: string) => { const p = ping(); return ask(ip, 'POST', PING_PATH, p.headers, p.raw); };

beforeAll(async () => {
    h.link = { enabled: true, applicationId: BOT_APP, publicKey: KEY.publicKey, guildId: BOT_GUILD };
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
        try { await ask('203.0.113.250', 'GET', '/api/version'); break; } catch { await new Promise((r) => setTimeout(r, 50)); }
    }
}, timeBudget(60_000));

afterAll(async () => {
    if (server?.listening) await new Promise<void>((resolve) => server?.close(() => resolve()));
    for (const [k, v] of Object.entries({ ...priorEnv, ...h.prior })) {
        if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
});

describe('a provider tripped into the blackhole still reaches its door', () => {

    it("Discord: ten saves of a stranger's interactions URL at a scanner path black the address out; every org's PING, and its routine check's 401, still come through", async () => {
        const ip = '198.18.131.6';
        expect((await genuinePing(ip)).status).toBe(200);
        for (let i = 0; i < 10; i += 1) {
            for (const flip of [false, true]) {
                const p = ping(STRANGER, '999000000000000131', flip);
                expect((await ask(ip, 'POST', '/.env', p.headers, p.raw)).status).toBe(404);
            }
        }
        expect(await blackedOut(ip)).toBe(true);
        const genuine = await genuinePing(ip);
        expect([genuine.status, genuine.text]).toEqual([200, '{"type":1}']);
        // An org with no link answers its byte-equal 401 (never the gate's 404), and the org's own bad-signature check gets the 401 Discord needs.
        const other = ping();
        expect((await ask(ip, 'POST', '/api/discord/interactions/22222222-2222-4222-8222-222222222222', other.headers, other.raw)).status).toBe(401);
        const check = ping(KEY, BOT_APP, true);
        expect((await ask(ip, 'POST', PING_PATH, check.headers, check.raw)).status).toBe(401);
        expect((await ask(ip, 'GET', '/.env')).status).toBe(404);
        expect(await blackedOut(ip)).toBe(true);
    }, timeBudget(20_000));

    it("a stranger's endpoint at a page path trips it too (a stray write counts): the door still answers from that address", async () => {
        const ip = '198.18.135.6';
        for (let i = 0; i < 20; i += 1) {
            await ask(ip, 'POST', '/billing-hook', { 'content-type': 'application/json', 'user-agent': `Hook/${i}` }, '{}');
        }
        expect(await blackedOut(ip)).toBe(true);
        expect((await genuinePing(ip)).status).toBe(200);
        expect((await ask(ip, 'POST', '/billing-hook', { 'content-type': 'application/json' }, '{}')).status).toBe(404);
    }, timeBudget(20_000));

    it('only the one door passes a blocked address, as its route matches it; a near miss, another verb and every other path stay 404', async () => {
        const ip = '198.18.134.6';
        for (let i = 0; i < 20; i += 1) await ask(ip, 'GET', `/wp-${i}`);
        expect(await blackedOut(ip)).toBe(true);
        // As Express matches the route (a trailing slash): it is answered by its own route, never by anything behind it.
        const p = ping();
        const slash = await ask(ip, 'POST', `${PING_PATH}/`, p.headers, p.raw);
        expect([slash.status, slash.text]).toEqual([200, '{"type":1}']);
        expect((await ask(ip, 'POST', '/api/discord/interactions/not-an-org', { 'content-type': 'application/json' }, '{}')).status).toBe(401);
        const misses: Array<[string, string]> = [
            ['POST', '/api/stripe'],
            ['GET', PING_PATH], ['POST', '/api/discord/interactions/'], ['POST', '/api/discord/interactions'], ['POST', `${PING_PATH}/x`],
            ['POST', '/api/services'], ['GET', '/'],
        ];
        for (const [method, path] of misses) {
            const r = await ask(ip, method, path, { 'content-type': 'application/json' }, method === 'GET' ? undefined : '{}');
            expect([method, path, r.status, r.text]).toEqual([method, path, 404, 'Not Found']);
        }
    }, timeBudget(20_000));
});

describe('the rule alone', () => {
    it('POST at the route as Express matches it, and nothing else', () => {
        for (const path of [`/api/discord/interactions/${BOT_ORG}`, '/api/discord/interactions/x/', '/Api/Discord/Interactions/%2F']) {
            expect([path, providerDoor('POST', path)]).toEqual([path, true]);
        }
        for (const path of ['/api/stripe', '/api/discord/interactions/', '/api/discord/interactions', '/api/discord/interactions/a/b', '/api/discord', '/x/api/stripe', '']) {
            expect([path, providerDoor('POST', path)]).toEqual([path, false]);
        }
        for (const method of ['GET', 'HEAD', 'PUT', 'OPTIONS', 'post']) expect([method, providerDoor(method, `/api/discord/interactions/${BOT_ORG}`)]).toEqual([method, false]);
    });
});

// @vitest-environment node
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import http from 'node:http';
import net from 'node:net';
import { createHmac } from 'node:crypto';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// The global /api limiter (api/requestAllowance.ts), over real HTTP against the REAL server.ts (as tests/serverProcess.test.ts
// boots it). A session token that verifies is counted on its member, 300 a minute wherever they ask from; everything else, and
// every portal door, on the address at 100; an address's signed-in requests together at 1,500, met after the member's own, and a
// request it refuses taken off its member again. A session that has ended is nobody's, whoever told the process so (the marks
// themselves: tests/endedSessions.test.ts). The clock is held, so no window rolls over but where a case moves it.
//
// Mutation-proved: the marks or the force sign-out not asked; a newer session refused with the older; nothing given back, or the member's count emptied; the start's read
// not asked for; keyed on the address again; the token read without its signature or its expiry; a token in the Authorization header read as a session; the length bound,
// the portal rule or its case removed; the address counted first, or not at all; the member keyed on the token, or on the address as well; the host in the key; the words
// as text, no Retry-After, a cacheable refusal.
// =============================================================================

const h = vi.hoisted(() => ({ memberReads: 0, contexts: 0 }));
/** The members a read finds (none, unless a case seeds one), and how often the start's read was asked for. */
const w = vi.hoisted(() => ({ users: new Map<number, Record<string, unknown>>(), learns: 0 }));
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
    resolveContext: async () => { h.contexts++; return { type: 'TENANT', organizationId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', slug: 'live' }; },
}));
vi.mock('../lib/db', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db')>()),
    getPlatformSettings: async () => ({}),
    getPlatformSettingsWithOrigin: async () => ({ settings: {}, origin: 'fresh' }),
    lastKnownMaintenanceSettings: () => ({}),
    getUserById: async (id: number) => { h.memberReads++; return w.users.get(id) ?? null; },
    learnEndedSessions: async () => { w.learns++; },
    getSessionRevocationWatermark: async () => ({ timestamp: null, keepSession: null, degraded: false }),
    resolveActingUser: async (u: unknown) => u,
    findActiveBan: async () => null,
    getOrgEnforcement: async () => ({ suspended: false, locked: false, lockedSince: null }),
    getSystemRoles: async () => ({ client: { id: 9, name: 'Client' } }),
}));

const ANYONE = 100;
const MEMBER = 300;
const ADDRESS = 1_500;
const WORDS = 'Too many requests, please try again later.';

let port = 0;
let server: http.Server | undefined;
let signToken: typeof import('../lib/auth').signToken;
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

interface Answer { status: number; headers: http.IncomingHttpHeaders; body: string }
type Headers = Record<string, string>;
let agent: http.Agent;

function send(headers: Headers, path = '/api/version', method = 'GET', body?: string): Promise<Answer> {
    return new Promise((resolve, reject) => {
        const req = http.request({
            host: '127.0.0.1', port, method, path, agent,
            headers: { host: 'live.myrsi.org', ...(body === undefined ? {} : { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)) }), ...headers },
        }, (res) => {
            let out = '';
            res.setEncoding('utf8');
            res.on('data', (c: string) => { out += c; });
            res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: out }));
        });
        req.on('error', reject);
        req.end(body);
    });
}

/** `n` of the same request, 25 at a time: the statuses, counted. */
async function burst(n: number, headers: Headers): Promise<Record<number, number>> {
    const seen: Record<number, number> = {};
    for (let left = n; left > 0; left -= 25) {
        for (const r of await Promise.all(Array.from({ length: Math.min(25, left) }, () => send(headers)))) seen[r.status] = (seen[r.status] ?? 0) + 1;
    }
    return seen;
}

let nextAddress = 0;
let nextMember = 5_000;
/** An address, and a member, no other case has used. */
const address = (): string => { nextAddress++; return `198.51.${100 + Math.floor(nextAddress / 250)}.${1 + (nextAddress % 250)}`; };
const member = (): number => ++nextMember;
const from = (ip: string, ...more: Headers[]): Headers => Object.assign({ 'cf-connecting-ip': ip }, ...more);
const cookie = (token: string, name = '__Host-myrsi_session'): Headers => ({ cookie: `other=1; ${name}=${encodeURIComponent(token)}` });
/** A member's session as the browser sends it: the session cookie (16.0.6: the one place a session is read). */
const session = (token: string): Headers => cookie(token);
/** A token in an Authorization header, which is no session. */
const header = (token: string): Headers => ({ authorization: `Bearer ${token}` });
const limitOf = (r: Answer): number => Number(r.headers['ratelimit-limit']);
const remainingOf = (r: Answer): number => Number(r.headers['ratelimit-remaining']);

/** A token whose payload and signature are ours to choose; the key is the test server's own. */
function signed(payload: Record<string, unknown>, key = process.env.JWT_SECRET ?? ''): string {
    // Every session token names its member's row; a case that is about something else carries one.
    const data = Buffer.from(JSON.stringify({ memberCreatedAt: '2026-01-01T00:00:00+00:00', ...payload })).toString('base64');
    return `${data}.${createHmac('sha256', key).update(data).digest('hex')}`;
}
const unsignedPayload = (payload: Record<string, unknown>) => Buffer.from(JSON.stringify(payload)).toString('base64');
const hourOn = () => Date.now() + 3_600_000;
const later = (seconds: number) => { vi.setSystemTime(Date.now() + seconds * 1_000); };
const nowIso = () => new Date().toISOString();
const ORG = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

/** `act` with every statement it makes answered `{ data: { id }, error: null }`. */
async function answered(act: () => Promise<unknown>): Promise<void> {
    const { supabase } = await import('../lib/supabaseServer');
    const chain: unknown = new Proxy({}, {
        get: (_t, verb) => (verb === 'then' ? (ok: (v: unknown) => unknown) => Promise.resolve({ data: { id: 1 }, error: null }).then(ok) : () => chain),
    });
    const spy = vi.spyOn(supabase, 'from').mockImplementation((() => chain) as unknown as typeof supabase.from);
    try { await act(); } finally { spy.mockRestore(); }
}

/** A live stream opened and closed again: its status. */
function openStream(headers: Headers): Promise<number> {
    return new Promise((resolve, reject) => {
        const req = http.request({ host: '127.0.0.1', port, path: '/api/live', agent: false, headers: { host: 'live.myrsi.org', 'x-myrsi-live': '1', ...headers } }, (res) => {
            res.on('error', () => undefined);
            resolve(res.statusCode ?? 0);
            req.destroy();
        });
        req.on('error', reject);
        req.end();
    });
}
const act = (headers: Headers, action: string) => send({ origin: 'https://live.myrsi.org', ...headers }, '/api/services', 'POST', JSON.stringify({ action, payload: {} }));

beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-25T12:00:00Z') });
    port = await freePort();
    process.env.PORT = String(port);
    process.env.CRON_DISABLED = '1';
    process.env.TRUST_CF_PROXY = '1';
    vi.spyOn(process, 'exit').mockImplementation((() => undefined) as unknown as typeof process.exit);
    const realOn = process.on.bind(process);
    const onSpy = vi.spyOn(process, 'on').mockImplementation(((event: string, fn: (...a: unknown[]) => void) => (
        event === 'SIGTERM' || event === 'SIGINT' ? process : realOn(event, fn))) as typeof process.on);
    const realCreate = http.createServer;
    const spy = vi.spyOn(http, 'createServer').mockImplementation(((...args: Parameters<typeof http.createServer>) => {
        server = realCreate(...args);
        return server;
    }) as typeof http.createServer);
    try {
        await import('../server');
    } finally {
        spy.mockRestore();
        onSpy.mockRestore();
    }
    ({ signToken } = await import('../lib/auth'));
    agent = new http.Agent({ keepAlive: true, maxSockets: 25 });
    for (let i = 0; i < 100; i++) {
        try { await send(from(address())); break; } catch { await new Promise((r) => setTimeout(r, 50)); }
    }
}, timeBudget(60_000));

afterAll(async () => {
    agent.destroy();
    server?.closeAllConnections();
    if (server?.listening) await new Promise<void>((resolve) => server?.close(() => resolve()));
    vi.useRealTimers();
    for (const [k, v] of Object.entries(priorEnv)) {
        if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
});

beforeEach(() => { h.memberReads = 0; h.contexts = 0; });

describe('a caller with no session', () => {
    it('keeps 100 a minute per address, refused in words with Retry-After, and is admitted when the minute ends', async () => {
        const ip = address();
        const first = await send(from(ip));
        expect([limitOf(first), remainingOf(first)]).toEqual([ANYONE, ANYONE - 1]);
        expect(await burst(ANYONE - 1, from(ip))).toEqual({ 200: ANYONE - 1 });
        later(20);
        const refused = await send(from(ip));
        expect(refused.status).toBe(429);
        expect(refused.headers['content-type']).toMatch(/^application\/json/);
        expect(JSON.parse(refused.body)).toEqual({ success: false, message: WORDS });
        expect(refused.headers['retry-after']).toBe('40');
        expect(refused.headers['cache-control']).toBe('private, no-store');
        expect((await send(from(address()))).status).toBe(200);
        later(40);
        expect((await send(from(ip))).status).toBe(200);
    });
});

// Security stage 3, LOW 1: a page on another site, open in a tab at the address (or a hundred pictures it links), spent the address's
// 100 and closed its sign-in, its signed-out boot and the portal for as long as it stayed open.
describe("another site's page", () => {
    const img = { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'no-cors', 'sec-fetch-dest': 'image' };
    const ours = { 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' };
    const followedLink = { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' };

    it("spends a count of its own at the address: the address's own requests are answered after a hundred of its pictures", async () => {
        const ip = address();
        expect(await burst(ANYONE, from(ip, img))).toEqual({ 200: ANYONE });
        expect((await send(from(ip, img))).status).toBe(429);
        expect((await send(from(ip, ours))).status).toBe(200);
        expect((await send(from(ip))).status).toBe(200);
    });

    it("a link followed from another site is the address's own, and the address's own 100 still hold", async () => {
        const ip = address();
        expect(await burst(ANYONE, from(ip, followedLink))).toEqual({ 200: ANYONE });
        expect((await send(from(ip, ours))).status).toBe(429);
        expect((await send(from(ip, img))).status).toBe(200);
    });
});

// A page on another org of ours (<slug>.myrsi.org) loading pictures from our hosts sends `same-site`; they spent the
// address's 100 and closed its sign-in, signed-out boot and portal.
describe("another of our hosts' page", () => {
    const sameSiteImg = { 'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'no-cors', 'sec-fetch-dest': 'image' };
    const sameSiteFetch = { 'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' };
    const ours = { 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' };
    const crossImg = { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'no-cors', 'sec-fetch-dest': 'image' };

    it("a hundred same-site pictures spend the page count: the address's own request is still answered", async () => {
        const ip = address();
        expect(await burst(ANYONE, from(ip, sameSiteImg))).toEqual({ 200: ANYONE });
        expect((await send(from(ip, sameSiteImg))).status).toBe(429);
        expect((await send(from(ip, crossImg))).status).toBe(429);
        expect((await send(from(ip, ours))).status).toBe(200);
    });

    it("a same-site cors fetch still spends the address's own 100", async () => {
        const ip = address();
        expect(await burst(ANYONE, from(ip, sameSiteFetch))).toEqual({ 200: ANYONE });
        expect((await send(from(ip, ours))).status).toBe(429);
        expect((await send(from(ip, sameSiteImg))).status).toBe(200);
    });
});

describe('a signed-in member', () => {
    it.each<[string, (token: string) => Headers]>([
        ['the session cookie', (t) => cookie(t)], ['the cookie by its plain name', (t) => cookie(t, 'myrsi_session')],
    ])('has 300 a minute by %s, and a refusal the browser can wait on', async (_ride, ride) => {
        const mine = from(address(), ride(signToken({ userId: member(), memberCreatedAt: '2026-01-01T00:00:00+00:00' })));
        const first = await send(mine);
        expect([limitOf(first), remainingOf(first)]).toEqual([MEMBER, MEMBER - 1]);
        expect(await burst(MEMBER - 1, mine)).toEqual({ 200: MEMBER - 1 });
        later(30);
        const refused = await send(mine);
        expect(refused.status).toBe(429);
        expect(JSON.parse(refused.body)).toEqual({ success: false, message: WORDS });
        expect(refused.headers['retry-after']).toBe('30');
        expect(refused.headers['cache-control']).toBe('private, no-store');
        later(30);
        expect((await send(mine)).status).toBe(200);
    }, timeBudget(30_000));

    it('is one allowance over their sessions, their addresses and any host they name', async () => {
        const id = member();
        const one = signToken({ userId: id, memberCreatedAt: '2026-01-01T00:00:00+00:00' });
        later(1);
        const two = signToken({ userId: id, memberCreatedAt: '2026-01-01T00:00:00+00:00' });
        expect(two).not.toBe(one);
        expect(await burst(150, from(address(), session(one)))).toEqual({ 200: 150 });
        expect(await burst(100, from(address(), cookie(two)))).toEqual({ 200: 100 });
        expect(await burst(50, from(address(), session(two), { host: 'other.myrsi.org', 'x-forwarded-host': 'third.myrsi.org' }))).toEqual({ 200: 50 });
        expect((await send(from(address(), session(one)))).status).toBe(429);
        expect((await send(from(address(), session(two), { host: 'fourth.myrsi.org' }))).status).toBe(429);
    }, timeBudget(30_000));

    it('has their own beside another member at one address, and neither spends what a caller with no session has there', async () => {
        const ip = address();
        const a = from(ip, session(signToken({ userId: member(), memberCreatedAt: '2026-01-01T00:00:00+00:00' })));
        const b = from(ip, session(signToken({ userId: member(), memberCreatedAt: '2026-01-01T00:00:00+00:00' })));
        expect(await burst(MEMBER + 1, a)).toEqual({ 200: MEMBER, 429: 1 });
        expect(await burst(120, b)).toEqual({ 200: 120 });
        const anon = await send(from(ip));
        expect([anon.status, remainingOf(anon)]).toEqual([200, ANYONE - 1]);
        // And the other way: the address's 100 spent, and more, with no session.
        expect(await burst(ANYONE + 60, from(ip))).toEqual({ 200: ANYONE - 1, 429: 61 });
        expect((await send(b)).status).toBe(200);
    }, timeBudget(30_000));

    it('is told their own figures, never what their neighbours spent', async () => {
        const ip = address();
        await burst(40, from(ip, session(signToken({ userId: member(), memberCreatedAt: '2026-01-01T00:00:00+00:00' }))));
        const r = await send(from(ip, session(signToken({ userId: member(), memberCreatedAt: '2026-01-01T00:00:00+00:00' }))));
        for (const [k, v] of [['ratelimit-limit', '300'], ['ratelimit-remaining', '299'], ['x-ratelimit-limit', '300'], ['x-ratelimit-remaining', '299']]) expect(r.headers[k], k).toBe(v);
    });

    it('costs no read: none to be counted, and a refusal comes before the context and the member are read', async () => {
        const mine = from(address(), session(signToken({ userId: member(), memberCreatedAt: '2026-01-01T00:00:00+00:00' })));
        expect(await burst(MEMBER, mine)).toEqual({ 200: MEMBER });
        expect((await send(mine, '/api/query?target=state&subset=main')).status).toBe(429);
        expect((await send(mine, '/api/services', 'POST', JSON.stringify({ action: 'system:nope', payload: {} }))).status).toBe(429);
        expect(h).toEqual({ memberReads: 0, contexts: 0 });
    }, timeBudget(30_000));
});

describe('what is no member session is counted on the address', () => {
    it.each<[string, () => Headers]>([
        ['another key signed it', () => session(signed({ userId: member(), exp: hourOn() }, 'another-key-another-key-another-key-another'))],
        ['its payload was changed', () => session(`${unsignedPayload({ userId: member(), exp: hourOn() })}.${signToken({ userId: 1, memberCreatedAt: '2026-01-01T00:00:00+00:00' }).split('.')[1]}`)],
        ['it carries no signature', () => cookie(`${unsignedPayload({ userId: member(), exp: hourOn() })}.`)],
        ['it has expired', () => cookie(signed({ userId: member(), exp: Date.now() - 1 }))],
        ['it was signed for another purpose', () => session(signed({ userId: member(), exp: hourOn(), purpose: 'admin_setup' }))],
        ['its member is not a number', () => session(signed({ userId: 'abc', exp: hourOn() }))],
        ['it is longer than any of ours', () => session(signed({ userId: member(), exp: hourOn(), pad: 'a'.repeat(512) }))],
        ['it is junk', () => session('junk')],
        ['it is empty', () => cookie('')],
        ['it rides in another cookie (the portal holds its own, sealed)', () => cookie(signToken({ userId: member(), memberCreatedAt: '2026-01-01T00:00:00+00:00' }), '__Host-myrsi_portal')],
        ['a live session token in an Authorization header (16.0.6: the cookie alone is read)', () => header(signToken({ userId: member(), memberCreatedAt: '2026-01-01T00:00:00+00:00' }))],
    ])('%s', async (_name, headers) => {
        const ip = address();
        const r = await send(from(ip, headers()));
        expect([r.status, limitOf(r), remainingOf(r)]).toEqual([200, ANYONE, ANYONE - 1]);
        // The address's own count, not one of the token's: a plain caller there is next in it.
        expect(remainingOf(await send(from(ip)))).toBe(ANYONE - 2);
    });

    it('the controls: the same signer, live; the cookie beside another member\'s token in the header; a cookie where the header holds no token', async () => {
        const id = member();
        expect(limitOf(await send(from(address(), session(signed({ userId: id, exp: hourOn() })))))).toBe(MEMBER);
        const both = await send(from(address(), header(signToken({ userId: member(), memberCreatedAt: '2026-01-01T00:00:00+00:00' })), cookie(signed({ userId: id, exp: hourOn() }))));
        expect([limitOf(both), remainingOf(both)]).toEqual([MEMBER, MEMBER - 2]);
        const bare = await send(from(address(), { authorization: 'Bearer' }, cookie(signToken({ userId: id, memberCreatedAt: '2026-01-01T00:00:00+00:00' }))));
        expect([limitOf(bare), remainingOf(bare)]).toEqual([MEMBER, MEMBER - 3]);
    });

    it('a flood of made-up tokens is one address and its 100, however many it makes up', async () => {
        const ip = address();
        const seen: Record<number, number> = {};
        for (let i = 0; i < ANYONE + 20; i++) {
            const r = await send(from(ip, session(signed({ userId: member(), exp: hourOn() }, `key-${i}-key-key-key-key-key-key`))));
            seen[r.status] = (seen[r.status] ?? 0) + 1;
        }
        expect(seen).toEqual({ 200: ANYONE, 429: 20 });
    });

    it.each<[string, number, (headers: Headers) => Promise<Answer>]>([
        ['a read', 1, (headers) => send(headers)],
        ['an act, whose body cap reads the cookie above the limiter', 3, (headers) => act(headers, 'user:heartbeat')],
    ])('a refusal decodes one value each time it reads a cookie that repeats its name: %s', async (_name, reads, ask) => {
        const ip = address();
        await burst(ANYONE, from(ip));
        const decode = vi.spyOn(globalThis, 'decodeURIComponent');
        try {
            // 510 repeats (8,160 characters): under the 8 kB bound past which the header carries no session and is not split.
            const junk = await ask(from(ip, { cookie: 'myrsi_session=%;'.repeat(510) }));
            expect([junk.status, junk.body]).toEqual([429, JSON.stringify({ success: false, message: WORDS })]);
            const decoded = decode.mock.calls.filter(([value]) => value === '%').length;
            expect(decoded).toBeGreaterThan(0);
            expect(decoded).toBeLessThanOrEqual(reads);
        } finally {
            decode.mockRestore();
        }
    });
});

describe('one address', () => {
    it('spends 1,500 signed-in requests a minute in all; a member past their own allowance spends none of them', async () => {
        const ip = address();
        const as = (id: number) => from(ip, session(signToken({ userId: id, memberCreatedAt: '2026-01-01T00:00:00+00:00' })));
        expect(await burst(MEMBER + 500, as(member()))).toEqual({ 200: MEMBER, 429: 500 });
        for (let i = 0; i < 3; i++) expect(await burst(MEMBER, as(member()))).toEqual({ 200: MEMBER });
        expect(await burst(ADDRESS - 4 * MEMBER - 1, as(member()))).toEqual({ 200: ADDRESS - 4 * MEMBER - 1 });
        const late = member();
        expect((await send(as(late))).status).toBe(200);
        later(15);
        // The 1,501st, from an account that has asked for one thing: refused, in the words and for the address's own wait.
        const refused = await send(as(late));
        expect(refused.status).toBe(429);
        expect(JSON.parse(refused.body)).toEqual({ success: false, message: WORDS });
        expect(refused.headers['retry-after']).toBe('45');
        expect(refused.headers['cache-control']).toBe('private, no-store');
        expect((await send(as(member()))).status).toBe(429);
        // Elsewhere they are admitted; the address's sign-in page is not closed; and the minute's end opens it again.
        expect((await send(from(address(), session(signToken({ userId: late, memberCreatedAt: '2026-01-01T00:00:00+00:00' }))))).status).toBe(200);
        expect((await send(from(ip))).status).toBe(200);
        later(45);
        expect((await send(as(late))).status).toBe(200);
    }, timeBudget(60_000));

    it('an IPv6 address is its /56, as at every limiter, for both its counts', async () => {
        const a = await send(from('2001:db8:aa:bb00::1'));
        const b = await send(from('2001:db8:aa:bbff::2'));
        expect(remainingOf(b)).toBe(remainingOf(a) - 1);
        for (let i = 0; i < ADDRESS / MEMBER; i++) {
            expect(await burst(MEMBER, from(`2001:db8:aa:bb0${i}::3`, session(signToken({ userId: member(), memberCreatedAt: '2026-01-01T00:00:00+00:00' }))))).toEqual({ 200: MEMBER });
        }
        expect((await send(from('2001:db8:aa:bb77::4', session(signToken({ userId: member(), memberCreatedAt: '2026-01-01T00:00:00+00:00' }))))).status).toBe(429);
        expect((await send(from('2001:db8:aa:cc00::4', session(signToken({ userId: member(), memberCreatedAt: '2026-01-01T00:00:00+00:00' }))))).status).toBe(200);
    }, timeBudget(60_000));
});

describe('signing out', () => {
    // A stolen session can spend its member's allowance; the member can still sign out (user:logout, which ends every session of
    // theirs), past the global 300 and the dispatcher's own 150 alike, and nothing else of theirs passes, a look-alike included.
    it('a member whose allowance is spent still signs out; nothing else of theirs passes', async () => {
        const id = member();
        w.users.set(id, { id, organizationId: ORG, roleId: 2, permissions: [], role: 'Member', tokensValidFrom: null, discordId: '50000000000000002', auth_user_id: null });
        const mine = from(address(), session(signToken({ userId: id, memberCreatedAt: '2026-01-01T00:00:00+00:00' })));
        const post = (path: string, body: unknown) => send({ origin: 'https://live.myrsi.org', ...mine }, path, 'POST', JSON.stringify(body));
        await answered(async () => {
            // The dispatcher's 150 a minute, spent by heartbeats (each counted on the member too).
            for (let left = 150; left > 0; left -= 25) {
                const rs = await Promise.all(Array.from({ length: 25 }, () => act(mine, 'user:heartbeat')));
                expect(rs.map((r) => r.status)).toEqual(Array(25).fill(200));
            }
            expect((await act(mine, 'user:heartbeat')).status).toBe(429);
            // The member's 300, spent.
            expect(await burst(MEMBER - 151, mine)).toEqual({ 200: MEMBER - 151 });
            const held = await send(mine);
            expect([held.status, JSON.parse(held.body)]).toEqual([429, { success: false, message: WORDS }]);
            expect((await act(mine, 'user:heartbeat')).status).toBe(429);
            // Look-alikes are counted: another action, the name with a space, the name outside the body, another door.
            expect((await post('/api/services', { action: 'user:logout ', payload: {} })).status).toBe(429);
            expect((await post('/api/services', { action: ['user:logout'], payload: {} })).status).toBe(429);
            expect((await post('/api/services?action=user:logout', { action: 'user:heartbeat', payload: {} })).status).toBe(429);
            expect((await send(mine, '/api/services?action=user:logout')).status).toBe(429);
            // Sign-out passes both.
            const out = await act(mine, 'user:logout');
            expect(out.status).toBe(200);
        });
    }, timeBudget(60_000));
});

// Every limiter ran after the JSON parser, so a caller already refused still had their body buffered and parsed (4 MB for any
// signed token, a signed-out one included). The body-free first pass refuses before the body.
describe('the body-free first pass', () => {
    const NOT_JSON = '{"action": "user:heartbeat", "payload": ';
    const post = (headers: Headers, body: string) => send({ origin: 'https://live.myrsi.org', ...headers }, '/api/services', 'POST', body);

    it('an address whose 100 are spent is refused 429 before its body is read, and the connection closed', async () => {
        const ip = address();
        expect(await burst(ANYONE, from(ip))).toEqual({ 200: ANYONE });
        const refused = await post(from(ip), NOT_JSON);
        // The parser never ran: not its 400 "not valid JSON".
        expect([refused.status, JSON.parse(refused.body)]).toEqual([429, { success: false, message: WORDS }]);
        expect(refused.headers.connection).toBe('close');
        expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);
        // A body from an address with room is still read and answered by its parser.
        expect((await post(from(address()), NOT_JSON)).status).toBe(400);
    });

    it('a member past their own allowance has their body read at 64 kB; sign-out still passes', async () => {
        const id = member();
        w.users.set(id, { id, organizationId: ORG, roleId: 2, permissions: [], role: 'Member', tokensValidFrom: null, discordId: '50000000000000003', auth_user_id: null });
        const mine = from(address(), session(signToken({ userId: id, memberCreatedAt: '2026-01-01T00:00:00+00:00' })));
        const large = JSON.stringify({ action: 'user:heartbeat', payload: { pad: 'x'.repeat(200 * 1024) } });
        // Within their allowance a 200 kB save is read at the member's 4 MB (and answered by the dispatcher, not 413).
        expect((await post(mine, large)).status).not.toBe(413);
        expect(await burst(MEMBER - 1, mine)).toEqual({ 200: MEMBER - 1 });
        const held = await post(mine, large);
        expect(held.status).toBe(413);
        expect(JSON.parse(held.body).message).toBe('Request body too large. This request may carry at most 64 kB.');
        await answered(async () => {
            expect((await act(mine, 'user:heartbeat')).status).toBe(429);
            expect((await act(mine, 'user:logout')).status).toBe(200);
        });
    }, timeBudget(30_000));

    it('a session that has ended earns the anyone\'s 64 kB, never the member\'s 4 MB', async () => {
        const id = member();
        const kept = signToken({ userId: id, memberCreatedAt: '2026-01-01T00:00:00+00:00' });
        const large = JSON.stringify({ action: 'user:heartbeat', payload: { pad: 'x'.repeat(200 * 1024) } });
        later(1);
        await answered(async () => (await import('../lib/db/users')).revokeUserSessions(id, ORG));
        later(1);
        const refused = await post(from(address(), session(kept)), large);
        expect(refused.status).toBe(413);
        expect(JSON.parse(refused.body).message).toBe('Request body too large. This request may carry at most 64 kB.');
    });

    it("an address whose signed-in 1,500 are spent refuses a member's body before reading it, a sign-out's included", async () => {
        later(61);
        const ip = address();
        const as = (uid: number) => from(ip, session(signToken({ userId: uid, memberCreatedAt: '2026-01-01T00:00:00+00:00' })));
        for (let i = 0; i < ADDRESS / MEMBER; i++) expect(await burst(MEMBER, as(member()))).toEqual({ 200: MEMBER });
        const refused = await post(as(member()), NOT_JSON);
        expect([refused.status, JSON.parse(refused.body)]).toEqual([429, { success: false, message: WORDS }]);
        expect(refused.headers.connection).toBe('close');
        expect((await act(as(member()), 'user:logout')).status).toBe(429);
    }, timeBudget(60_000));
});

describe('a session that has ended', () => {
    const revoke = async (id: number) => answered(async () => (await import('../lib/db/users')).revokeUserSessions(id, ORG));
    const ways: Array<[string, (id: number, kept: string) => Promise<unknown>]> = [
        ['they signed out, or a manager signed them out', revoke],
        ['their own stream, above the limiter, read it off their row', async (id) => {
            w.users.set(id, { id, organizationId: ORG, roleId: 2, permissions: [], role: 'Member', tokensValidFrom: nowIso(), discordId: '50000000000000001', auth_user_id: null });
            later(1);
            expect(await openStream(from(address(), session(signToken({ userId: id, memberCreatedAt: '2026-01-01T00:00:00+00:00' }))))).toBe(200);
        }],
        ['a door found that they are gone', async (_id, kept) => {
            expect((await act(from(address(), session(kept)), 'user:heartbeat')).status).toBe(401);
        }],
    ];

    it.each(ways)('spends none of its member\'s allowance and has its address\'s 100 (%s)', async (_way, end) => {
        const id = member();
        const kept = signToken({ userId: id, memberCreatedAt: '2026-01-01T00:00:00+00:00' });
        const others = signToken({ userId: member(), memberCreatedAt: '2026-01-01T00:00:00+00:00' });
        later(1);
        await end(id, kept);
        // A new minute: what told it was itself counted on the member.
        later(61);
        const fresh = signToken({ userId: id, memberCreatedAt: '2026-01-01T00:00:00+00:00' });
        h.memberReads = 0;
        const thief = address();
        const told = await send(from(thief, session(kept)));
        expect([told.status, limitOf(told), remainingOf(told)]).toEqual([200, ANYONE, ANYONE - 1]);
        expect(await burst(MEMBER, from(thief, session(kept)))).toEqual({ 200: ANYONE - 1, 429: MEMBER - ANYONE + 1 });
        expect(h.memberReads).toBe(0);
        // The member, at home with the session they signed in to since: all of their own 300.
        const home = address();
        const first = await send(from(home, cookie(fresh)));
        expect([first.status, limitOf(first), remainingOf(first)]).toEqual([200, MEMBER, MEMBER - 1]);
        expect(await burst(MEMBER - 1, from(home, cookie(fresh)))).toEqual({ 200: MEMBER - 1 });
        expect((await send(from(home, cookie(fresh)))).status).toBe(429);
        // Another member's session from before it is still theirs.
        expect(limitOf(await send(from(address(), session(others))))).toBe(MEMBER);
    }, timeBudget(30_000));

    it('never keeps its member from the app or from signing in, minute after minute', async () => {
        const id = member();
        const stolen = signToken({ userId: id, memberCreatedAt: '2026-01-01T00:00:00+00:00' });
        later(60);
        await revoke(id);
        later(1);
        const fresh = signToken({ userId: id, memberCreatedAt: '2026-01-01T00:00:00+00:00' });
        const thief = address();
        const home = address();
        for (let minute = 0; minute < 2; minute++) {
            await burst(MEMBER, from(thief, session(stolen)));
            expect((await act(from(home, cookie(fresh)), 'auth:begin_oauth')).status).not.toBe(429);
            // The dead cookie still in their own browser: on their address, which the thief has not touched.
            expect((await act(from(home, cookie(stolen)), 'auth:begin_oauth')).status).not.toBe(429);
            const boot = await send(from(home, cookie(fresh)), '/api/version');
            expect([boot.status, limitOf(boot), remainingOf(boot)]).toEqual([200, MEMBER, MEMBER - 2]);
            later(61);
        }
    }, timeBudget(30_000));

    it('and any number of them, of any number of members, are one address and its 100', async () => {
        const ids = Array.from({ length: 4 }, () => member());
        const kept = ids.map((userId) => signToken({ userId, memberCreatedAt: '2026-01-01T00:00:00+00:00' }));
        later(1);
        for (const id of ids) await revoke(id);
        later(1);
        const ip = address();
        expect(await burst(60, from(ip))).toEqual({ 200: 60 });
        const seen: Record<number, number> = {};
        for (const token of kept) for (const [k, n] of Object.entries(await burst(50, from(ip, session(token))))) seen[Number(k)] = (seen[Number(k)] ?? 0) + n;
        expect(seen).toEqual({ 200: ANYONE - 60, 429: 160 });
        for (const userId of ids) expect(remainingOf(await send(from(address(), session(signToken({ userId, memberCreatedAt: '2026-01-01T00:00:00+00:00' })))))).toBe(MEMBER - 1);
    }, timeBudget(30_000));

    it('is judged as the doors judge it: issued before the mark, and not at it', async () => {
        const id = member();
        const before = signToken({ userId: id, memberCreatedAt: '2026-01-01T00:00:00+00:00' });
        vi.setSystemTime(Date.now() + 1);
        const at = signToken({ userId: id, memberCreatedAt: '2026-01-01T00:00:00+00:00' });
        await revoke(id);
        expect(limitOf(await send(from(address(), session(before))))).toBe(ANYONE);
        expect(limitOf(await send(from(address(), session(at))))).toBe(MEMBER);
    });

    it('is everyone\'s from before the platform\'s force sign-out, as this process last knew it', async () => {
        const { updatePlatformSetting } = await import('../lib/db/platform');
        const kept = signToken({ userId: member(), memberCreatedAt: '2026-01-01T00:00:00+00:00' });
        later(1);
        await answered(() => updatePlatformSetting('force_logout_timestamp', nowIso()));
        try {
            later(1);
            expect(limitOf(await send(from(address(), session(kept))))).toBe(ANYONE);
            expect(limitOf(await send(from(address(), session(signToken({ userId: member(), memberCreatedAt: '2026-01-01T00:00:00+00:00' })))))).toBe(MEMBER);
        } finally {
            await answered(() => updatePlatformSetting('force_logout_timestamp', null));
        }
        expect(limitOf(await send(from(address(), session(kept))))).toBe(MEMBER);
    });

    it('the start asks for the marks a restart would lose', () => {
        expect(w.learns).toBe(1);
    });
});

describe('what an address may not ask', () => {
    it('is taken off its member again: an address spends at most its 1,500 on members', async () => {
        const ip = address();
        const tokens = Array.from({ length: 8 }, () => signToken({ userId: member(), memberCreatedAt: '2026-01-01T00:00:00+00:00' }));
        for (let i = 0; i < 5; i++) expect(await burst(MEMBER, from(ip, session(tokens[i])))).toEqual({ 200: MEMBER });
        for (let i = 5; i < 8; i++) expect(await burst(MEMBER, from(ip, session(tokens[i])))).toEqual({ 429: MEMBER });
        // The refusal says none remain, never the member's own room the address will not give.
        const told = await send(from(ip, session(tokens[5])));
        expect([told.status, remainingOf(told), told.headers['x-ratelimit-remaining']]).toEqual([429, 0, '0']);
        expect(told.headers['ratelimit-reset']).toBe(told.headers['retry-after']);
        for (let i = 5; i < 8; i++) {
            const r = await send(from(address(), session(tokens[i])));
            expect([r.status, remainingOf(r)]).toEqual([200, MEMBER - 1]);
        }
        // Neither more nor less than was refused: what they had spent elsewhere stays spent.
        const late = signToken({ userId: member(), memberCreatedAt: '2026-01-01T00:00:00+00:00' });
        const home = address();
        expect(await burst(11, from(home, session(late)))).toEqual({ 200: 11 });
        expect(await burst(50, from(ip, session(late)))).toEqual({ 429: 50 });
        expect(remainingOf(await send(from(home, session(late))))).toBe(MEMBER - 12);
        // And past their own allowance they are refused on it, there and elsewhere.
        expect(await burst(MEMBER, from(home, session(late)))).toEqual({ 200: MEMBER - 12, 429: 12 });
        expect((await send(from(ip, session(late)))).status).toBe(429);
        expect((await send(from(home, session(late)))).status).toBe(429);
    }, timeBudget(60_000));
});

describe("an address's refusal names the address's reset", () => {
    it('in the legacy pair too: X-RateLimit-Reset is when the address opens again, not the member', async () => {
        const ip = address();
        const opened = Date.now();
        for (let i = 0; i < 5; i++) expect(await burst(MEMBER, from(ip, session(signToken({ userId: member(), memberCreatedAt: '2026-01-01T00:00:00+00:00' }))))).toEqual({ 200: MEMBER });
        // A member whose own minute starts 30 seconds into the address's.
        later(30);
        const told = await send(from(ip, session(signToken({ userId: member(), memberCreatedAt: '2026-01-01T00:00:00+00:00' }))));
        expect(told.status).toBe(429);
        expect(told.headers['x-ratelimit-reset']).toBe(String(Math.ceil((opened + 60_000) / 1000)));
        expect(told.headers['ratelimit-reset']).toBe('30');
    }, timeBudget(60_000));
});

describe('every other limiter', () => {
    const call = JSON.stringify({ action: 'auth:finalize_setup', payload: {} });
    it.each<[string, string, string | undefined, number]>([
        ['GET', '/api/status', undefined, 60],
        ['GET', '/api/live', undefined, 30],
        ['GET', '/api/live/board/40000000-0000-4000-8000-000000000004', undefined, 30],
        ['GET', '/api/public?resource=nothing', undefined, 30],
        ['POST', '/api/org/upload', '{}', 40],
        ['POST', '/api/services', call, 10],
        ['GET', '/sw.js', undefined, 150],
    ])('%s %s keeps its own figure on the address for a signed-in member', async (method, path, body, figure) => {
        const ip = address();
        const first = await send(from(ip, session(signToken({ userId: member(), memberCreatedAt: '2026-01-01T00:00:00+00:00' }))), path, method, body);
        const second = await send(from(ip, session(signToken({ userId: member(), memberCreatedAt: '2026-01-01T00:00:00+00:00' }))), path, method, body);
        expect([limitOf(first), limitOf(second)]).toEqual([figure, figure]);
        // Two members at one address share it.
        expect(remainingOf(second)).toBe(remainingOf(first) - 1);
    });
});

describe('the browser', () => {
    it('reads its wait off the refusal as before (lib/readRetry.ts)', async () => {
        const { retryAfterMsOf, isRetryableRead } = await import('../lib/readRetry');
        const mine = from(address(), session(signToken({ userId: member(), memberCreatedAt: '2026-01-01T00:00:00+00:00' })));
        await burst(MEMBER, mine);
        const r = await send(mine, '/api/query?target=state&subset=duty');
        expect(retryAfterMsOf({ headers: { get: (name) => String(r.headers[name.toLowerCase()] ?? '') || null } })).toBe(60_000);
        expect(isRetryableRead({ status: r.status })).toBe(true);
    }, timeBudget(30_000));
});

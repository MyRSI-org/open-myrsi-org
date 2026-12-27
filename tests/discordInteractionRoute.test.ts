// @vitest-environment node
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import http from 'node:http';
import net from 'node:net';
import { timeBudget } from './helpers/timeBudget';
import { BOT_APP, BOT_GUILD, BOT_ORG, BOT_TOKEN, botTestKey, commandBody, signedBody } from './helpers/discordInteraction';
import { storedWindow } from './fixtures/maintenanceDispatcher';

// =============================================================================
// POST /api/discord/interactions/:orgId over real HTTP: boots the REAL server.ts (as tests/maintenanceRoutes.test.ts does), so the wiring is under test too:
// ahead of the JSON parser and the global limiter, the raw bytes, the 64 kb bound, the limiter counting only refusals. Real ed25519. What sits behind the
// route (the link's read, who the caller is, the commands) is a stand-in here: tests/botIdentity.test.ts holds the identity, and the webhook is a stubbed
// fetch, so the answer Discord would read is what is asserted.
//
// Mutation-proved: route moved below express.json (raw bytes); the 64 kb limit raised; the limiter's predicate counting every answer; the signature check
// answering true; the PING moved below the application check; the application check, the guild check and the replay guard each removed; the close's
// check removed; the deferred answer awaited behind the handler; runDetached's catch removed (the unhandled rejection case goes red); the finish's fixed-word
// wrapper removed (the token reaches a log).
// =============================================================================

const h = vi.hoisted(() => ({
    settings: {} as Record<string, unknown>,
    link: null as null | Record<string, unknown>,
    /** Another org's link, by org id (null: the org has no row); an org not named here reads `link`. */
    links: {} as Record<string, null | Record<string, unknown>>,
    linkFails: false,
    caller: { ok: true } as Record<string, unknown>,
    callerAsks: [] as string[],
    commandRan: [] as unknown[],
    command: null as null | ((call: any) => Promise<unknown>),
    autocomplete: null as null | ((call: any) => Promise<unknown>),
    patches: [] as Array<{ url: string; body: any }>,
    fetchRejects: null as null | Error,
    fetchStatus: 200,
    audits: [] as any[],
    logged: [] as string[],
    // 065: the stored claims, which outlive a restart (_resetInteractionRoute clears the process's memory, never these).
    claimed: new Set<string>(),
    claimFails: false,
    claimAsks: 0,
    /** The key each signature check ran with. */
    checkedKeys: [] as string[],
}));

vi.mock('../lib/commsBot/link', () => ({
    readInteractionLink: async (org: string) => {
        if (h.linkFails) throw new Error('down');
        return Object.hasOwn(h.links, org) ? h.links[org] : h.link;
    },
    forgetInteractionLink: () => undefined,
}));
vi.mock('../lib/commsBot/claims', () => ({
    claimInteraction: async (_org: string, id: string) => {
        h.claimAsks += 1;
        if (h.claimFails) return 'failed';
        if (h.claimed.has(id)) return 'replay';
        h.claimed.add(id);
        return 'first';
    },
}));
vi.mock('../lib/commsBot/verify', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/commsBot/verify')>();
    return {
        ...actual,
        verifyInteractionSignature: (input: Parameters<typeof actual.verifyInteractionSignature>[0]) => {
            h.checkedKeys.push(input.publicKey);
            return actual.verifyInteractionSignature(input);
        },
    };
});
vi.mock('../lib/commsBot/identity', () => ({
    resolveBotCaller: async (_org: string, discordId: string) => {
        h.callerAsks.push(discordId);
        return h.caller;
    },
}));
vi.mock('../lib/commsBot/commands', () => ({
    BOT_COMMANDS: {
        test: async (call: unknown) => {
            h.commandRan.push(call);
            return h.command ? h.command(call) : { content: 'done' };
        },
    },
    BOT_AUTOCOMPLETES: { test: async (call: unknown) => (h.autocomplete ? h.autocomplete(call) : [{ name: 'Medic', value: 'medic' }]) },
    BOT_COMPONENTS: {
        claim: { defer: 'update', run: async () => ({ content: 'Claimed.' }) },
        ack: { defer: 'reply', run: async () => ({ content: 'Acknowledged.' }) },
    },
}));
vi.mock('../lib/audit', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/audit')>()),
    securityAudit: (r: unknown) => { h.audits.push(r); },
}));
vi.mock('../lib/platformHealth', async (importOriginal) => ({
    ...(await importOriginal<object>()),
    probeDatabase: async () => undefined,
    platformHealth: () => ({ down: false, since: null, checkedAt: null }),
}));
vi.mock('../lib/db', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db')>();
    return {
        ...actual,
        getPlatformSettings: async () => h.settings,
        getPlatformSettingsWithOrigin: async () => ({ settings: h.settings, origin: 'fresh' }),
        lastKnownMaintenanceSettings: () => h.settings,
    };
});

const KEY = botTestKey();
const STRANGER = botTestKey();
const LINK = { enabled: true, applicationId: BOT_APP, publicKey: KEY.publicKey, guildId: BOT_GUILD };
const PATH = `/api/discord/interactions/${BOT_ORG}`;
const REFUSAL = "You can't use that here.";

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

type Reply = { status: number; body: any; text: string; ms: number; headers: http.IncomingHttpHeaders };
function post(path: string, headers: Record<string, string>, body: Buffer): Promise<Reply> {
    const at = Date.now();
    return new Promise((resolve, reject) => {
        const req = http.request({ host: '127.0.0.1', port, method: 'POST', path, headers }, (res) => {
            let out = '';
            res.on('data', (c: Buffer) => { out += c; });
            res.on('end', () => {
                let parsed: unknown = out;
                try { parsed = JSON.parse(out); } catch { /* not JSON */ }
                resolve({ status: res.statusCode ?? 0, body: parsed, text: out, ms: Date.now() - at, headers: res.headers });
            });
        });
        req.on('error', reject);
        req.end(body);
    });
}

/** A signed POST. `from` keeps each case in its own limiter bucket. */
const send = (over: Record<string, unknown> = {}, from = '198.51.100.1', path = PATH) => {
    const s = signedBody(KEY, JSON.stringify(commandBody(over)));
    return post(path, { ...s.headers, 'cf-connecting-ip': from }, s.raw);
};

const realFetch = globalThis.fetch;
beforeAll(async () => {
    port = await freePort();
    process.env.PORT = String(port);
    process.env.CRON_DISABLED = '1';
    process.env.TRUST_CF_PROXY = '1';
    vi.stubGlobal('fetch', async (url: unknown, init?: RequestInit) => {
        const u = String(url);
        if (!u.includes('/webhooks/')) return realFetch(url as string, init);
        if (h.fetchRejects) throw h.fetchRejects;
        h.patches.push({ url: u, body: JSON.parse(String(init?.body)) });
        return new Response('{}', { status: h.fetchStatus });
    });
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
        try {
            await new Promise<void>((resolve, reject) => {
                http.get({ host: '127.0.0.1', port, path: '/api/version' }, (r) => { r.resume(); r.on('end', () => resolve()); }).on('error', reject);
            });
            break;
        } catch {
            await new Promise((r) => setTimeout(r, 50));
        }
    }
}, timeBudget(60_000));

afterAll(async () => {
    vi.unstubAllGlobals();
    if (server) await new Promise<void>((resolve) => server?.close(() => resolve()));
    for (const [k, v] of Object.entries(priorEnv)) {
        if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
});

beforeEach(async () => {
    h.settings = {};
    h.link = { ...LINK };
    h.links = {};
    h.linkFails = false;
    h.caller = { ok: true, ctx: { type: 'TENANT', organizationId: BOT_ORG }, member: { id: 5 }, viewer: { id: 5 } };
    h.callerAsks = [];
    h.commandRan = [];
    h.command = null;
    h.autocomplete = null;
    h.patches = [];
    h.fetchRejects = null;
    h.fetchStatus = 200;
    h.audits = [];
    h.claimed.clear();
    h.claimFails = false;
    h.claimAsks = 0;
    h.checkedKeys = [];
    (await import('../api/discordInteractions'))._resetInteractionRoute();
});

const counters = async () => (await import('../api/discordInteractions')).interactionRouteCounters();
const finished = async (n = 1) => { await vi.waitFor(() => expect(h.patches.length).toBeGreaterThanOrEqual(n), { timeout: timeBudget(4000) }); };

describe('the signature', () => {
    it('is read over the raw bytes: a body no JSON.stringify would write still verifies, so the route is ahead of the parser', async () => {
        const body = Buffer.from(`{ "type" : 1 ,\n  "id":"500000000000000000",\t"é":"\\u00e9" }`, 'utf8');
        const s = signedBody(KEY, body);
        const r = await post(PATH, { ...s.headers, 'cf-connecting-ip': '198.51.100.2' }, s.raw);
        expect(r.status).toBe(200);
        expect(r.body).toEqual({ type: 1 });
    });

    it('a bad one is a 401 with a counter and no audit row (Discord probes on purpose)', async () => {
        const before = (await counters()).badSignatures;
        const s = signedBody(STRANGER, JSON.stringify({ type: 1 }));
        const r = await post(PATH, { ...s.headers, 'cf-connecting-ip': '198.51.100.3' }, s.raw);
        expect(r.status).toBe(401);
        expect((await counters()).badSignatures).toBe(before + 1);
        expect(h.audits).toEqual([]);
    });

    it('nothing is run or read on a bad one: no caller, no command', async () => {
        const s = signedBody(STRANGER, JSON.stringify(commandBody()));
        const r = await post(PATH, { ...s.headers, 'cf-connecting-ip': '198.51.100.3' }, s.raw);
        expect(r.status).toBe(401);
        expect(h.callerAsks).toEqual([]);
        expect(h.commandRan).toEqual([]);
    });

    // The link comes from memory for every org, and an org with no link pays the same ed25519 check a linked org's bad signature does, against a key
    // nobody's row holds, so the time of the 401 does not tell which orgs turned the bot on either.
    it('an org with no link runs the same signature check a linked org\'s bad signature does, and still answers the one 401', async () => {
        const NO_LINK = '55555555-5555-4555-8555-555555555555';
        h.links[NO_LINK] = null;
        const s = signedBody(KEY, JSON.stringify(commandBody()));
        h.checkedKeys = [];
        const linked = await post(PATH, { ...s.headers, 'x-signature-timestamp': String(Math.floor(Date.now() / 1000) - 1), 'cf-connecting-ip': '198.51.100.13' }, s.raw);
        const unlinked = await post(`/api/discord/interactions/${NO_LINK}`, { ...s.headers, 'cf-connecting-ip': '198.51.100.13' }, s.raw);
        expect([linked.status, unlinked.status]).toEqual([401, 401]);
        expect(unlinked.text).toBe(linked.text);
        expect(h.checkedKeys).toHaveLength(2);
        expect(h.checkedKeys[0]).toBe(KEY.publicKey);
        expect(h.checkedKeys[1]).toMatch(/^[0-9a-f]{64}$/);
        expect(h.checkedKeys[1]).not.toBe(KEY.publicKey);
    });

    it('an unsigned post, an org with no link and a path that is no uuid read byte-equal: no oracle for who turned the bot on', async () => {
        const unsigned = await post(PATH, { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.4' }, Buffer.from('{"type":1}'));
        h.link = null;
        const s = signedBody(KEY, '{"type":1}');
        const noLink = await post(PATH, { ...s.headers, 'cf-connecting-ip': '198.51.100.4' }, s.raw);
        h.link = { ...LINK };
        const notUuid = await post('/api/discord/interactions/not-a-uuid', { ...s.headers, 'cf-connecting-ip': '198.51.100.4' }, s.raw);
        expect([unsigned.status, noLink.status, notUuid.status]).toEqual([401, 401, 401]);
        expect(noLink.text).toBe(unsigned.text);
        expect(notUuid.text).toBe(unsigned.text);
    });

    it('a body that is not application/json is never parsed: it is a failed check', async () => {
        const s = signedBody(KEY, '{"type":1}');
        const r = await post(PATH, { ...s.headers, 'content-type': 'text/plain', 'cf-connecting-ip': '198.51.100.5' }, s.raw);
        expect(r.status).toBe(401);
    });

    it('a link read that fails is a fault, not a refusal: a 503, never the 401 that makes Discord remove the URL', async () => {
        h.linkFails = true;
        const before = (await counters()).badSignatures;
        const r = await send({ type: 1 }, '198.51.100.6');
        expect(r.status).toBe(503);
        expect((await counters()).badSignatures).toBe(before);
    });

    it('signed garbage is a 400 and nothing runs', async () => {
        const s = signedBody(KEY, 'not json');
        const r = await post(PATH, { ...s.headers, 'cf-connecting-ip': '198.51.100.7' }, s.raw);
        expect(r.status).toBe(400);
    });
});

describe('PING', () => {
    it('answers PONG, and reads no caller', async () => {
        const r = await send({ type: 1 }, '198.51.100.8');
        expect(r.status).toBe(200);
        expect(r.body).toEqual({ type: 1 });
        expect(h.callerAsks).toEqual([]);
    });

    it('answers PONG on a row not yet enabled: turn-on writes the row first, and Discord pings it', async () => {
        h.link = { ...LINK, enabled: false };
        expect((await send({ type: 1 }, '198.51.100.8')).body).toEqual({ type: 1 });
    });

    it('answers PONG through a close: Discord would remove a URL that failed its check', async () => {
        h.settings = { maintenance_mode: true, maintenance_scope: 'platform_wide' };
        expect((await send({ type: 1 }, '198.51.100.8')).body).toEqual({ type: 1 });
    });
});

describe('the body bound', () => {
    it('64 kb goes through and past it is a 413 that reaches nothing', async () => {
        const pad = (size: number) => JSON.stringify({ type: 1, pad: 'x'.repeat(size) });
        const fits = signedBody(KEY, pad(60 * 1024));
        const ok = await post(PATH, { ...fits.headers, 'cf-connecting-ip': '198.51.100.9' }, fits.raw);
        expect(ok.status).toBe(200);
        const over = signedBody(KEY, pad(65 * 1024));
        const big = await post(PATH, { ...over.headers, 'cf-connecting-ip': '198.51.100.9' }, over.raw);
        expect(big.status).toBe(413);
        expect(h.commandRan).toEqual([]);
    });
});

describe('the limiter counts only refusals', () => {
    it('a flood of bad signatures from one address stops at the cap', async () => {
        const { DISCORD_INTERACTION_MAX } = await import('../lib/commsBot/verify');
        const s = signedBody(STRANGER, '{"type":1}');
        const statuses: number[] = [];
        for (let i = 0; i < DISCORD_INTERACTION_MAX + 3; i++) {
            statuses.push((await post(PATH, { ...s.headers, 'cf-connecting-ip': '198.51.100.10' }, s.raw)).status);
        }
        expect(statuses.slice(0, DISCORD_INTERACTION_MAX).every((x) => x === 401)).toBe(true);
        expect(statuses.slice(DISCORD_INTERACTION_MAX)).toEqual([429, 429, 429]);
    }, timeBudget(30_000));

    it('real traffic past the cap from one address never meets it', async () => {
        const { DISCORD_INTERACTION_MAX } = await import('../lib/commsBot/verify');
        const statuses = new Set<number>();
        for (let i = 0; i < DISCORD_INTERACTION_MAX + 10; i++) statuses.add((await send({ type: 1 }, '198.51.100.11')).status);
        expect([...statuses]).toEqual([200]);
    }, timeBudget(30_000));

    it('another address is not capped by that flood', async () => {
        const s = signedBody(STRANGER, '{"type":1}');
        expect((await post(PATH, { ...s.headers, 'cf-connecting-ip': '198.51.100.12' }, s.raw)).status).toBe(401);
    });
});

// The door is the path's org only when the body names that org's application; whatever Discord relays for another application (a stranger's endpoint check,
// the org's own old application) is the unknown door's.
describe('the limiter counts per address and door', () => {
    const OTHER_ORG = '22222222-2222-4222-8222-222222222222';
    const OTHER_APP = '100000000000000077';
    const FOREIGN_APP = '999000000000000001';
    const OLD_APP = '100000000000000042';
    const madeUp = (i: number) => `33333333-3333-4333-8333-${String(i).padStart(12, '0')}`;
    /** A refusal: signed by a key the org does not hold, its body naming `appId` (or none). */
    const refusal = (path: string, from: string, appId?: string) => {
        const s = signedBody(STRANGER, JSON.stringify(appId ? { type: 1, application_id: appId } : { type: 1 }));
        return post(path, { ...s.headers, 'cf-connecting-ip': from }, s.raw);
    };
    /** Discord's deliberately bad signature: a body signed by nobody, its signature's bytes flipped. */
    const badSignature = (path: string, from: string, appId: string) => {
        const s = signedBody(STRANGER, JSON.stringify({ type: 1, application_id: appId, id: '500000000000000001' }));
        const sig = s.headers['x-signature-ed25519'];
        const flipped = (sig[0] === 'a' ? 'b' : 'a') + sig.slice(1);
        return post(path, { ...s.headers, 'x-signature-ed25519': flipped, 'cf-connecting-ip': from }, s.raw);
    };
    const flood = async (paths: (i: number) => string, from: string, appId?: string) => {
        const { DISCORD_INTERACTION_MAX } = await import('../lib/commsBot/verify');
        const statuses: number[] = [];
        for (let i = 0; i < DISCORD_INTERACTION_MAX + 2; i++) statuses.push((await refusal(paths(i), from, appId)).status);
        expect(statuses.slice(0, DISCORD_INTERACTION_MAX).every((x) => x === 401)).toBe(true);
        expect(statuses.slice(DISCORD_INTERACTION_MAX)).toEqual([429, 429]);
    };

    it("a linked door's refusals that name its own application hold that door alone: another org's delivery and the unknown door from the address are not held", async () => {
        h.links[OTHER_ORG] = { ...LINK, applicationId: OTHER_APP, publicKey: botTestKey().publicKey };
        await flood(() => `/api/discord/interactions/${OTHER_ORG}`, '198.51.100.20', OTHER_APP);
        expect((await send({ type: 1 }, '198.51.100.20')).status).toBe(200);
        expect((await refusal(`/api/discord/interactions/${madeUp(0)}`, '198.51.100.20')).status).toBe(401);
    }, timeBudget(30_000));

    it("a door with no link (a deleted org's) holds the unknown door alone: a linked org's delivery from the address is answered", async () => {
        h.links[madeUp(0)] = null;
        await flood(() => `/api/discord/interactions/${madeUp(0)}`, '198.51.100.21');
        expect((await send({ type: 1 }, '198.51.100.21')).status).toBe(200);
    }, timeBudget(30_000));

    it('made-up org ids share one door per address, and a path that is no org id is the same door', async () => {
        for (let i = 0; i < 200; i++) h.links[madeUp(i)] = null;
        await flood((i) => `/api/discord/interactions/${madeUp(i)}`, '198.51.100.22');
        for (let i = 150; i < 160; i++) expect((await refusal(`/api/discord/interactions/${madeUp(i)}`, '198.51.100.22')).status).toBe(429);
        expect((await refusal('/api/discord/interactions/not-an-org', '198.51.100.22')).status).toBe(429);
        expect((await send({ type: 1 }, '198.51.100.22')).status).toBe(200);
    }, timeBudget(30_000));

    // A stranger saving the org's URL as their application's (Discord's endpoint check; a PING signed with the stranger's key and one with a bad
    // signature, both naming the stranger's application) and the org's own old application, all from Discord's address, at the org's door.
    it("what Discord relays for other applications at a linked org's door holds none of that org's deliveries, and its own routine check keeps its 401", async () => {
        const DISCORD = '198.51.100.24';
        const OLD = botTestKey();
        const statuses: number[] = [];
        for (let i = 0; i < 45; i++) {
            statuses.push((await refusal(PATH, DISCORD, FOREIGN_APP)).status);
            statuses.push((await badSignature(PATH, DISCORD, FOREIGN_APP)).status);
        }
        for (let i = 0; i < 30; i++) {
            const s = signedBody(OLD, JSON.stringify(commandBody({ type: 4, application_id: OLD_APP })));
            statuses.push((await post(PATH, { ...s.headers, 'cf-connecting-ip': DISCORD }, s.raw)).status);
        }
        expect(statuses.length).toBe(120);
        expect(new Set(statuses)).toEqual(new Set([401]));
        // The org's genuine PING and command from that address.
        expect((await send({ type: 1 }, DISCORD)).status).toBe(200);
        expect((await send({}, DISCORD)).status).toBe(200);
        // Discord's routine check of the org's own URL names the org's application: its 401 still comes, so Discord keeps the URL.
        expect((await badSignature(PATH, DISCORD, BOT_APP)).status).toBe(401);
        // The stranger's next save meets the door they filled.
        expect((await refusal(PATH, DISCORD, FOREIGN_APP)).status).toBe(429);
    }, timeBudget(30_000));

    it('a body past 64 kb is counted at the unknown door: 413 to the cap, then 429; the linked org\'s delivery from the address is answered', async () => {
        const { DISCORD_INTERACTION_MAX } = await import('../lib/commsBot/verify');
        const FROM = '198.51.100.25';
        const big = Buffer.from(JSON.stringify({ type: 1, application_id: BOT_APP, pad: 'x'.repeat(65 * 1024) }));
        const statuses: number[] = [];
        for (let i = 0; i < DISCORD_INTERACTION_MAX + 2; i++) statuses.push((await post(PATH, { 'content-type': 'application/json', 'cf-connecting-ip': FROM }, big)).status);
        expect(statuses.slice(0, DISCORD_INTERACTION_MAX).every((x) => x === 413)).toBe(true);
        expect(statuses.slice(DISCORD_INTERACTION_MAX)).toEqual([429, 429]);
        expect((await send({ type: 1 }, FROM)).status).toBe(200);
        expect(h.commandRan).toEqual([]);
    }, timeBudget(30_000));

    // A caller who cannot name an org's application meets the unknown door at every org, so its count does not move differently at an org that turned
    // the bot on.
    it("a refusal at a linked org that does not name its application counts with an unlinked org's: the same door, the same remaining count", async () => {
        const FROM = '198.51.100.26';
        h.links[madeUp(1)] = null;
        h.links[madeUp(2)] = null;
        const remaining = async (path: string) => {
            const r = await refusal(path, FROM);
            expect(r.status).toBe(401);
            return Number(r.headers['ratelimit-remaining']);
        };
        const counts = [await remaining(`/api/discord/interactions/${madeUp(1)}`), await remaining(PATH), await remaining(`/api/discord/interactions/${madeUp(2)}`)];
        expect(counts).toEqual([counts[0], counts[0] - 1, counts[0] - 2]);
    });

    // The door once had a second limiter, counting on the address alone the link reads that found no link and refusing before the read, so deleted orgs'
    // stale applications filled Discord's address and every org not read that minute (a Turn on's signed PING among them) got 429.
    it("120 deleted orgs' stale applications from Discord's address hold no linked org's delivery from it, read for the first time or not", async () => {
        const DISCORD = '198.51.100.23';
        const STALE = botTestKey();
        for (let i = 0; i < 120; i++) h.links[madeUp(i)] = null;
        const stale: number[] = [];
        for (let i = 0; i < 120; i++) {
            const s = signedBody(STALE, JSON.stringify(commandBody()));
            stale.push((await post(`/api/discord/interactions/${madeUp(i)}`, { ...s.headers, 'cf-connecting-ip': DISCORD }, s.raw)).status);
        }
        expect(new Set(stale)).toEqual(new Set([401]));
        // The linked org's first delivery of the minute (its link not read before), a PING as Discord sends during Turn on.
        expect((await send({ type: 1 }, DISCORD)).status).toBe(200);
        // A second linked org, just turned on, its own key and application (Discord's PING names it, as every interaction does).
        const FRESH = '44444444-4444-4444-8444-444444444444';
        const FRESH_APP = '100000000000000044';
        const freshKey = botTestKey();
        h.links[FRESH] = { ...LINK, applicationId: FRESH_APP, publicKey: freshKey.publicKey };
        const ping = signedBody(freshKey, JSON.stringify({ type: 1, application_id: FRESH_APP }));
        expect((await post(`/api/discord/interactions/${FRESH}`, { ...ping.headers, 'cf-connecting-ip': DISCORD }, ping.raw)).status).toBe(200);
        // A command, too.
        expect((await send({}, DISCORD)).status).toBe(200);
    }, timeBudget(30_000));
});

// Express-rate-limit gives a hit back only on 'finish', which Node never emits once the client has gone. Discord stops waiting at 3 s, so a genuine
// delivery we answered late was counted as a refusal; the door now gives an aborted delivery its slot back, as Stripe's does.
describe('an aborted delivery gives its slot back', () => {
    it("125 genuine autocompletes whose connection closed before the answer hold nothing: the org's next delivery from that address is answered", async () => {
        const FROM = '198.51.100.27';
        let started = 0;
        h.autocomplete = () => {
            started++;
            return new Promise((r) => setTimeout(() => r([]), 300));
        };
        for (let batch = 0; batch < 5; batch++) {
            const open: http.ClientRequest[] = [];
            const closed: Promise<void>[] = [];
            for (let i = 0; i < 25; i++) {
                // Each from its own Discord user: one user meets the 60 a minute per user and org first, and this case is
                // about the door's slot, not that limit.
                const s = signedBody(KEY, JSON.stringify(commandBody({ type: 4, member: { user: { id: String(500000000000000000n + BigInt(batch * 25 + i)) } } })));
                const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: PATH, headers: { ...s.headers, 'cf-connecting-ip': FROM } }, (res) => { res.resume(); });
                req.on('error', () => undefined);
                closed.push(new Promise((r) => req.on('close', () => r())));
                req.end(s.raw);
                open.push(req);
            }
            // Each is past the limiter and waiting on its choices: then the client goes, as Discord does at 3 s.
            await vi.waitFor(() => expect(started).toBe((batch + 1) * 25), { timeout: timeBudget(4000) });
            for (const req of open) req.destroy();
            await Promise.all(closed);
        }
        await new Promise((r) => setTimeout(r, 100));
        expect((await send({ type: 1 }, FROM)).status).toBe(200);
    }, timeBudget(30_000));
});

describe('the application and the guild', () => {
    const refused = (r: Reply) => {
        expect(r.status).toBe(200);
        expect(r.body.type).toBe(4);
        expect(r.body.data.flags).toBe(64);
        expect(r.body.data.allowed_mentions).toEqual({ parse: [] });
        expect(r.body.data.content).toBe(REFUSAL);
    };

    it('another application id is refused and runs nothing', async () => {
        refused(await send({ application_id: '100000000000000999' }, '198.51.100.13'));
        expect(h.callerAsks).toEqual([]);
    });

    it('another guild is refused and runs nothing', async () => {
        refused(await send({ guild_id: '200000000000000999' }, '198.51.100.13'));
        expect(h.callerAsks).toEqual([]);
    });

    it('a DM (no guild) is refused and runs nothing', async () => {
        const { member: _member, guild_id: _guild, ...dm } = commandBody();
        void _member; void _guild;
        const s = signedBody(KEY, JSON.stringify({ ...dm, user: { id: '300000000000000003' } }));
        refused(await post(PATH, { ...s.headers, 'cf-connecting-ip': '198.51.100.13' }, s.raw));
        expect(h.callerAsks).toEqual([]);
    });

    it('a row turned off refuses a command: on and off is one switch', async () => {
        h.link = { ...LINK, enabled: false };
        refused(await send({}, '198.51.100.13'));
        expect(h.callerAsks).toEqual([]);
    });
});

describe('the replay guard', () => {
    it('an interaction id seen in the window runs once', async () => {
        const body = commandBody();
        const first = await send(body, '198.51.100.14');
        await finished();
        const second = await send(body, '198.51.100.14');
        expect(first.body).toEqual({ type: 5, data: { flags: 64 } });
        expect(second.body).toEqual({ type: 5, data: { flags: 64 } });
        await new Promise((r) => setTimeout(r, 50));
        expect(h.commandRan.length).toBe(1);
        expect(h.patches.length).toBe(1);
    });

    it('a button replay answers as the first did', async () => {
        const body = commandBody({ type: 3, data: { custom_id: 'claim:42' } });
        await send(body, '198.51.100.14');
        expect((await send(body, '198.51.100.14')).body).toEqual({ type: 6 });
    });

    // 065: the memory goes with the process; the stored claim does not.
    it('a replay after a restart, inside its 5 minutes, runs nothing: the stored claim answers it as the first was', async () => {
        const body = commandBody();
        await send(body, '198.51.100.15');
        await finished();
        (await import('../api/discordInteractions'))._resetInteractionRoute();
        const again = await send(body, '198.51.100.15');
        expect(again.body).toEqual({ type: 5, data: { flags: 64 } });
        await new Promise((r) => setTimeout(r, 50));
        expect(h.commandRan.length).toBe(1);
        expect(h.patches.length).toBe(1);
        expect(h.callerAsks.length).toBe(1);
    });

    it('a button replayed after a restart answers as the first did and runs nothing', async () => {
        const button = commandBody({ type: 3, data: { custom_id: 'claim:42' } });
        await send(button, '198.51.100.15');
        await finished();
        const asked = h.callerAsks.length;
        (await import('../api/discordInteractions'))._resetInteractionRoute();
        expect((await send(button, '198.51.100.15')).body).toEqual({ type: 6 });
        await new Promise((r) => setTimeout(r, 50));
        expect(h.callerAsks.length).toBe(asked);
    });

    // An autocomplete only reads, so it is never claimed; no claim row per keystroke, and a replay answers choices again.
    it('an autocomplete writes no claim and holds no memory: the same id answers its choices again', async () => {
        const typing = commandBody({ type: 4 });
        expect((await send(typing, '198.51.100.15')).body).toEqual({ type: 8, data: { choices: [{ name: 'Medic', value: 'medic' }] } });
        expect((await send(typing, '198.51.100.15')).body).toEqual({ type: 8, data: { choices: [{ name: 'Medic', value: 'medic' }] } });
        expect(h.claimAsks).toBe(0);
        expect(h.claimed.size).toBe(0);
    });

    it('the memory is the first check: a replay inside the process asks the store nothing', async () => {
        const body = commandBody();
        await send(body, '198.51.100.15');
        await send(body, '198.51.100.15');
        expect(h.claimAsks).toBe(1);
    });

    it('a claim that cannot be written refuses in words and runs nothing (fail closed); autocomplete, never claimed, still answers', async () => {
        h.claimFails = true;
        const reply = await send(commandBody(), '198.51.100.16');
        expect(reply.status).toBe(200);
        expect(reply.body).toEqual({ type: 4, data: { content: 'Something went wrong. Try the app.', flags: 64, allowed_mentions: { parse: [] } } });
        await new Promise((r) => setTimeout(r, 50));
        expect(h.commandRan).toEqual([]);
        expect(h.callerAsks).toEqual([]);
        expect(h.patches).toEqual([]);
        expect((await send(commandBody({ type: 4 }), '198.51.100.16')).body).toEqual({ type: 8, data: { choices: [{ name: 'Medic', value: 'medic' }] } });
        expect(h.claimAsks).toBe(1);
    });

    it('after a failed claim the store decides a retry of the same id: it runs once the claim is written', async () => {
        const body = commandBody();
        h.claimFails = true;
        await send(body, '198.51.100.16');
        h.claimFails = false;
        expect((await send(body, '198.51.100.16')).body).toEqual({ type: 5, data: { flags: 64 } });
        await finished();
        expect(h.commandRan.length).toBe(1);
    });
});

describe('each Discord user is limited before they are known', () => {
    it('past the limit a command is answered in words at once: no caller read, no audit, nothing run; another user is not held', async () => {
        const { BOT_CALLER_LIMIT } = await import('../api/discordInteractions');
        h.caller = { ok: false, reason: 'no_row' };
        for (let i = 0; i < BOT_CALLER_LIMIT; i++) expect((await send({}, '198.51.100.19')).body).toEqual({ type: 5, data: { flags: 64 } });
        await finished(BOT_CALLER_LIMIT);
        const asks = h.callerAsks.length;
        expect(asks).toBe(BOT_CALLER_LIMIT);
        const held = await send({}, '198.51.100.19');
        expect(held.body).toEqual({ type: 4, data: { content: 'Too many commands. Try again in a minute.', flags: 64, allowed_mentions: { parse: [] } } });
        expect(h.callerAsks.length).toBe(asks);
        const other = await send({ member: { user: { id: '300000000000000099' } } }, '198.51.100.19');
        expect(other.body).toEqual({ type: 5, data: { flags: 64 } });
        await vi.waitFor(() => expect(h.callerAsks.length).toBe(asks + 1));
    }, timeBudget(30_000));

    // Autocompletes (one per keystroke) never spend the commands' bound; they have their own, and past it the choices are empty.
    it("a minute of autocompletes past the commands' bound, then a command: the command runs", async () => {
        const { BOT_CALLER_LIMIT, botCallerLimiter } = await import('../api/discordInteractions');
        for (let i = 0; i < BOT_CALLER_LIMIT + 1; i++) await send({ type: 4 }, '198.51.100.20');
        expect(botCallerLimiter._bucketCount()).toBe(0);
        expect((await send({}, '198.51.100.20')).body).toEqual({ type: 5, data: { flags: 64 } });
        await finished();
        expect(h.commandRan.length).toBe(1);
    }, timeBudget(30_000));

    it('past their own bound, autocompletes answer empty choices and read no caller; a command still runs', async () => {
        const { BOT_CHOICES_LIMIT } = await import('../api/discordInteractions');
        for (let i = 0; i < BOT_CHOICES_LIMIT; i++) await send({ type: 4 }, '198.51.100.21');
        const asks = h.callerAsks.length;
        expect((await send({ type: 4 }, '198.51.100.21')).body).toEqual({ type: 8, data: { choices: [] } });
        expect(h.callerAsks.length).toBe(asks);
        expect((await send({}, '198.51.100.21')).body).toEqual({ type: 5, data: { flags: 64 } });
    }, timeBudget(60_000));
});

describe('the close', () => {
    const CLOSES: Array<[string, Record<string, unknown>]> = [
        ['a bare platform-wide close', { maintenance_mode: true, maintenance_scope: 'platform_wide' }],
        ['a tenants-only close', { maintenance_mode: true, maintenance_scope: 'tenants_only' }],
        ['a window past its close', { maintenance_window: storedWindow('closed') }],
    ];
    for (const [what, settings] of CLOSES) {
        it(`${what}: words from the settings read alone, no caller read, nothing run`, async () => {
            h.settings = settings;
            const r = await send({}, '198.51.100.15');
            expect(r.status).toBe(200);
            expect(r.body).toEqual({ type: 4, data: { content: 'MyRSI is closed for maintenance.', flags: 64, allowed_mentions: { parse: [] } } });
            expect(h.callerAsks).toEqual([]);
            expect(h.commandRan).toEqual([]);
        });
    }

    // The close is judged before the stored claim, so an unreachable store never turns the close words into a fault.
    it('the close with the claim store failing: the close words, no claim written, nothing run', async () => {
        h.settings = { maintenance_mode: true };
        h.claimFails = true;
        const r = await send({}, '198.51.100.15');
        expect(r.body).toEqual({ type: 4, data: { content: 'MyRSI is closed for maintenance.', flags: 64, allowed_mentions: { parse: [] } } });
        expect(h.claimAsks).toBe(0);
        expect(h.commandRan).toEqual([]);
    });

    it('autocomplete in a close answers empty choices, the only shape it may', async () => {
        h.settings = { maintenance_mode: true };
        const r = await send({ type: 4 }, '198.51.100.15');
        expect(r.body).toEqual({ type: 8, data: { choices: [] } });
    });

    it('a pause does not stop the route: it is the dispatcher\'s gate, on every action behind it', async () => {
        h.settings = { maintenance_window: storedWindow('paused') };
        const r = await send({}, '198.51.100.15');
        expect(r.body).toEqual({ type: 5, data: { flags: 64 } });
        await finished();
    });
});

describe('deferred at once, finished through the webhook', () => {
    it('the answer leaves before the command is done', async () => {
        let release: (v: unknown) => void = () => undefined;
        h.command = () => new Promise((resolve) => { release = resolve; });
        const r = await send({}, '198.51.100.16');
        expect(r.body).toEqual({ type: 5, data: { flags: 64 } });
        await vi.waitFor(() => expect(h.commandRan.length).toBe(1));
        expect(h.patches).toEqual([]);
        release({ content: 'On duty.' });
        await finished();
        expect(h.patches[0].body).toEqual({ content: 'On duty.', allowed_mentions: { parse: [] } });
    });

    it('the finish goes to the application and token Discord signed', async () => {
        await send({}, '198.51.100.16');
        await finished();
        expect(h.patches[0].url).toBe(`https://discord.com/api/v10/webhooks/${BOT_APP}/${BOT_TOKEN}/messages/@original`);
    });

    it('the Discord id read is the signed member\'s, never an option', async () => {
        await send({ data: { name: 'test', options: [{ name: 'user', value: '999999999999999999' }] } }, '198.51.100.16');
        await finished();
        expect(h.callerAsks).toEqual(['300000000000000003']);
    });

    it('a Claim is type 6 and updates in place; the ✅ button answers privately', async () => {
        expect((await send({ type: 3, data: { custom_id: 'claim:1' } }, '198.51.100.17')).body).toEqual({ type: 6 });
        expect((await send({ type: 3, data: { custom_id: 'ack:1' } }, '198.51.100.17')).body).toEqual({ type: 5, data: { flags: 64 } });
        await finished(2);
        expect(h.patches.map((p) => p.body.content).sort()).toEqual(['Acknowledged.', 'Claimed.']);
    });

    it('a refused caller reads the one sentence, through the webhook, and no command runs', async () => {
        h.caller = { ok: false, reason: 'no_row' };
        await send({}, '198.51.100.17');
        await finished();
        expect(h.patches[0].body).toEqual({ content: REFUSAL, allowed_mentions: { parse: [] } });
        expect(h.commandRan).toEqual([]);
    });

    for (const name of ['constructor', '__proto__', 'hasOwnProperty', 'nope']) {
        it(`a command named ${name} is the one sentence: only a registered name runs`, async () => {
            await send({ data: { name } }, '198.51.100.18');
            await finished();
            expect(h.patches[0].body.content).toBe(REFUSAL);
        });
        it(`a button naming ${name} is the one sentence`, async () => {
            await send({ type: 3, data: { custom_id: `${name}:1` } }, '198.51.100.18');
            await finished();
            expect(h.patches[0].body.content).toBe(REFUSAL);
        });
    }

    it('another interaction type is refused in words', async () => {
        const r = await send({ type: 5 }, '198.51.100.18');
        expect(r.body.type).toBe(4);
        expect(r.body.data.content).toBe(REFUSAL);
    });
});

describe('contributors after the answer can never take the server down', () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
    beforeAll(() => { process.on('unhandledRejection', onUnhandled); });
    afterAll(() => { process.off('unhandledRejection', onUnhandled); });
    beforeEach(() => { unhandled.length = 0; });
    const settle = () => new Promise((r) => setTimeout(r, 60));

    it('a command that throws reads the fixed sentence, and rejects nothing', async () => {
        h.command = async () => { throw new Error('Postgres says: relation users does not exist'); };
        await send({}, '198.51.100.19');
        await finished();
        expect(h.patches[0].body.content).toBe('Something went wrong. Try the app.');
        await settle();
        expect(unhandled).toEqual([]);
    });

    it('a finish whose fetch throws rejects nothing, though the error holds the URL and its token', async () => {
        h.fetchRejects = new Error(`fetch failed: https://discord.com/api/v10/webhooks/${BOT_APP}/${BOT_TOKEN}/messages/@original`);
        const r = await send({}, '198.51.100.19');
        expect(r.status).toBe(200);
        await vi.waitFor(() => expect(h.commandRan.length).toBe(1));
        await settle();
        expect(unhandled).toEqual([]);
    });

    it('a finish Discord refuses rejects nothing', async () => {
        h.fetchStatus = 404;
        await send({}, '198.51.100.19');
        await finished();
        await settle();
        expect(unhandled).toEqual([]);
    });

    it('a caller read that throws rejects nothing either', async () => {
        h.caller = null as unknown as Record<string, unknown>;
        const r = await send({}, '198.51.100.19');
        expect(r.status).toBe(200);
        await settle();
        expect(unhandled).toEqual([]);
    });

    it('runDetached holds a sync throw and a rejection alike', async () => {
        const { runDetached } = await import('../api/discordInteractions');
        runDetached(() => { throw new Error('sync'); });
        runDetached(async () => { throw new Error('async'); });
        await settle();
        expect(unhandled).toEqual([]);
    });

    it('the failure\'s log line carries no token and no URL', async () => {
        const lines: string[] = [];
        const spyOut = vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: unknown) => { lines.push(String(chunk)); return true; }) as never);
        const spyErr = vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: unknown) => { lines.push(String(chunk)); return true; }) as never);
        const prior = process.env.LOG_LEVEL;
        process.env.LOG_LEVEL = 'debug';
        const { refreshLogLevel } = await import('../lib/log');
        refreshLogLevel();
        try {
            h.fetchRejects = new Error(`fetch failed: https://discord.com/api/v10/webhooks/${BOT_APP}/${BOT_TOKEN}/messages/@original`);
            await send({}, '198.51.100.19');
            await settle();
            await settle();
        } finally {
            spyOut.mockRestore();
            spyErr.mockRestore();
            process.env.LOG_LEVEL = prior;
            refreshLogLevel();
        }
        const all = lines.join('\n');
        expect(all).toContain('a bot interaction could not finish');
        expect(all).not.toContain(BOT_TOKEN);
        expect(all).not.toContain('/webhooks/');
    });
});

describe('autocomplete', () => {
    it('answers inside the request, with no deferred step', async () => {
        const r = await send({ type: 4 }, '198.51.100.20');
        expect(r.body).toEqual({ type: 8, data: { choices: [{ name: 'Medic', value: 'medic' }] } });
    });

    it('takes at most the 25 Discord allows', async () => {
        h.autocomplete = async () => Array.from({ length: 40 }, (_, i) => ({ name: `n${i}`, value: `v${i}` }));
        const r = await send({ type: 4 }, '198.51.100.20');
        expect(r.body.data.choices.length).toBe(25);
    });

    it('answers empty by 2.5 s when its read has not, well inside Discord\'s 3', async () => {
        h.autocomplete = () => new Promise(() => undefined);
        const r = await send({ type: 4 }, '198.51.100.20');
        expect(r.body).toEqual({ type: 8, data: { choices: [] } });
        expect(r.ms).toBeLessThan(2900);
        expect(r.ms).toBeGreaterThanOrEqual(2400);
    }, timeBudget(10_000));

    it('answers empty for a refused caller and a failing read: no error shows while typing', async () => {
        h.caller = { ok: false, reason: 'client' };
        expect((await send({ type: 4 }, '198.51.100.20')).body).toEqual({ type: 8, data: { choices: [] } });
        h.caller = { ok: true, ctx: {}, member: {}, viewer: {} };
        h.autocomplete = async () => { throw new Error('no'); };
        expect((await send({ type: 4 }, '198.51.100.20')).body).toEqual({ type: 8, data: { choices: [] } });
    });

    it('answers empty for a name that is not registered', async () => {
        expect((await send({ type: 4, data: { name: 'constructor' } }, '198.51.100.20')).body).toEqual({ type: 8, data: { choices: [] } });
    });
});

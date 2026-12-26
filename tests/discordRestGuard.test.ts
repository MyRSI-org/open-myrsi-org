// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// =============================================================================
// The platform-wide Discord REST guard. Every org's calls leave from one address, and Discord bars an address that
// answers 10,000 invalid requests (401, 403, a non-shared 429) in 10 minutes. Pins.
//   - a token Discord answered 401 is never sent again: a forced directory read repeated 100 times costs Discord its first
//     pair of calls only; a token saved since goes out (kill: drop the `rejected` check → 200 calls);
//   - a forced read never goes around a cached 401/403 for the same token and guild, and is made at most once in
//     FORCED_GUILD_READ_MS per org (kill: read the cache only when not forced);
//   - a caller that draws DISCORD_INVALID_PER_CALLER 403s is held to the window's end with a 403 of our own;
//   - the platform ceiling holds callers that drew an invalid answer and credentials never answered (a proven clean one
//     passes), the hard ceiling passes only proven clean callers, the last resort holds all, and the trip is logged as an
//     error (fresh tokens rotated past both ceilings: tests/discordRestGuardRotation.test.ts);
//   - Discord's limits: a 429 holds its route for its Retry-After, a global 429 the whole token, a bucket at Remaining 0 is
//     waited out when short, to its reset by Date.now() even when the timer ends a millisecond early;
//   - the OAuth exchange: an org's invalid_client is held without calling Discord; a new secret goes out;
//   - a member read answered 401 throws DiscordTokenRejected, and the bulk member sync stops at it.
// =============================================================================

const h = vi.hoisted(() => ({
    secrets: {} as Record<string, string | null>,
}));

vi.mock('../lib/secrets.js', async () => (await import('./helpers/secretsMock')).withOrgSecrets({
    getOrgSecret: vi.fn(async (_org: string | undefined, key: string) => h.secrets[key] ?? null),
    readBotSecrets: vi.fn(async () => ({ botToken: h.secrets.DISCORD_BOT_TOKEN ?? null, guildId: h.secrets.DISCORD_GUILD_ID ?? null })),
}));

import * as d from '../lib/discord';
import * as guard from '../lib/discordRestGuard';
import { cache } from '../lib/cache';
import { refreshLogLevel } from '../lib/log';

const GUILD = '123456789012345678';
const CHANNEL = '223456789012345678';
const API = 'https://discord.com/api/v10';

type Answer = { status: number; headers?: Record<string, string>; body?: unknown };

function stubFetch(answer: (url: string, init?: RequestInit) => Answer) {
    const calls: Array<{ url: string; auth: string | null }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url: String(url), auth: new Headers(init?.headers).get('authorization') });
        const a = answer(String(url), init);
        return new Response(a.status === 204 ? null : JSON.stringify(a.body ?? {}), { status: a.status, headers: a.headers });
    }));
    return calls;
}

let orgSeq = 0;
const nextOrg = () => `00000000-0000-4000-8000-${String(++orgSeq).padStart(12, '0')}`;

beforeEach(() => {
    h.secrets = { DISCORD_BOT_TOKEN: 'bot-token-a', DISCORD_GUILD_ID: GUILD, DISCORD_CLIENT_ID: 'client-1', DISCORD_CLIENT_SECRET: 'secret-1' };
    cache.clear();
    d._resetOAuthClientHolds();
});
afterEach(() => {
    process.env.LOG_LEVEL = 'silent';
    refreshLogLevel();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.restoreAllMocks();
});

describe('a token Discord rejected', () => {
    it('a forced directory read repeated 100 times sends the rejected token once; a new token goes out', async () => {
        const calls = stubFetch(() => ({ status: 401, body: { code: 0 } }));
        const org = nextOrg();
        for (let i = 0; i < 100; i++) {
            const read = await d.listGuildChannels(org, { forceRefresh: true });
            expect(read.error).not.toBeNull();
        }
        // The first read's two calls (the list and the name, side by side) are the only ones that left.
        expect(calls.length).toBeLessThanOrEqual(2);
        expect(guard.discordRestGuardState().rejectedTokens).toBe(1);

        h.secrets.DISCORD_BOT_TOKEN = 'bot-token-b';
        const before = calls.length;
        await d.listGuildChannels(org, { forceRefresh: true });
        expect(calls.length).toBeGreaterThan(before);
        expect(calls.at(-1)?.auth).toBe('Bot bot-token-b');
    });

    it('every bot path is held alike: botAct, botCall and a member read answer 401 without a request', async () => {
        const calls = stubFetch(() => ({ status: 401 }));
        expect(await d.readChannelTopic('bot-token-a', CHANNEL)).toEqual({ ok: false, status: 401, code: null });
        const sent = calls.length;
        expect(await d.readChannelTopic('bot-token-a', CHANNEL)).toEqual({ ok: false, status: 401, code: null });
        expect(await d.readBotApplication('bot-token-a')).toEqual({ ok: false, status: 401 });
        await expect(d.getDiscordMember('323456789012345678', nextOrg())).rejects.toBeInstanceOf(d.DiscordTokenRejected);
        expect(calls.length).toBe(sent);
    });

    it('a held answer says so and carries none of Discord\'s words', async () => {
        stubFetch(() => ({ status: 401, body: { message: '401: Unauthorized', code: 0 } }));
        await d.readChannelTopic('bot-token-a', CHANNEL);
        const held = await d.discordFetch(`${API}/channels/${CHANNEL}`, { headers: { Authorization: 'Bot bot-token-a' } });
        expect(held.status).toBe(401);
        expect(guard.isHeldAnswer(held)).toBe(true);
        expect(await held.json()).toEqual({});
    });
});

describe('a forced directory read', () => {
    it('never goes around a cached 403 for the same token and guild', async () => {
        const calls = stubFetch((url) => url.endsWith('/channels') ? { status: 403, body: { code: 50001 } } : { status: 200, body: { name: 'G' } });
        const org = nextOrg();
        await d.listGuildChannels(org, { forceRefresh: true });
        const sent = calls.length;
        for (let i = 0; i < 20; i++) {
            const read = await d.listGuildChannels(org, { forceRefresh: true });
            expect(read.error).toBe('Discord bot lacks the View Channels permission.');
        }
        expect(calls.length).toBe(sent);
    });

    it('is made at most once in FORCED_GUILD_READ_MS per org; a new guild is read at once', async () => {
        vi.useFakeTimers({ now: 10_000_000, toFake: ['Date'] });
        const calls = stubFetch((url) => url.endsWith('/channels') ? { status: 200, body: [] } : { status: 200, body: { name: 'G' } });
        const org = nextOrg();
        await d.listGuildChannels(org, { forceRefresh: true });
        expect(calls).toHaveLength(2);
        for (let i = 0; i < 10; i++) await d.listGuildChannels(org, { forceRefresh: true });
        expect(calls).toHaveLength(2);
        vi.setSystemTime(10_000_000 + d.FORCED_GUILD_READ_MS + 1);
        await d.listGuildChannels(org, { forceRefresh: true });
        expect(calls).toHaveLength(4);
        h.secrets.DISCORD_GUILD_ID = '133456789012345678';
        await d.listGuildChannels(org, { forceRefresh: true });
        expect(calls).toHaveLength(6);
    });
});

describe('repeated 403s', () => {
    it('a caller that draws DISCORD_INVALID_PER_CALLER 403s is held with a 403 of our own', async () => {
        const calls = stubFetch(() => ({ status: 403, body: { code: 50013 } }));
        for (let i = 0; i < 200; i++) await d.renameGuildChannel('bot-token-kicked', CHANNEL, 'x');
        expect(calls).toHaveLength(guard.DISCORD_INVALID_PER_CALLER);
        expect(await d.setChannelTopic('bot-token-kicked', CHANNEL, 'y')).toEqual({ ok: false, status: 403, code: null });
        // Another org's token is untouched.
        expect(await d.renameGuildChannel('bot-token-other', CHANNEL, 'x')).toMatchObject({ ok: false, status: 403, code: 50013 });
        expect(calls).toHaveLength(guard.DISCORD_INVALID_PER_CALLER + 1);
    });
});

describe('the platform ceiling', () => {
    const answer = (status: number, headers: Record<string, string> = {}) => new Response('{}', { status, headers });
    const as = (token: string): RequestInit => ({ headers: { Authorization: `Bot ${token}` } });
    const URL_ = `${API}/channels/${CHANNEL}`;

    it('holds every caller that drew an invalid answer, lets a clean one pass, then holds all at the hard ceiling', async () => {
        const lines: string[] = [];
        process.env.LOG_LEVEL = 'error';
        refreshLogLevel();
        vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string | Uint8Array) => { lines.push(String(chunk)); return true; }) as typeof process.stderr.write);
        // Many tokens, each below its own hold, together at the ceiling.
        const per = guard.DISCORD_INVALID_PER_CALLER - 1;
        let n = 0;
        for (let t = 0; n < guard.DISCORD_INVALID_CEILING; t++) {
            for (let i = 0; i < per && n < guard.DISCORD_INVALID_CEILING; i++, n++) guard.noteDiscordAnswer(URL_, as(`t${t}`), answer(403));
        }
        expect(guard.discordRestGuardState().invalidInWindow).toBe(guard.DISCORD_INVALID_CEILING);
        const suspect = await guard.beforeDiscordCall(URL_, as('t0'));
        expect(suspect?.status).toBe(429);
        // A clean caller Discord has answered passes; a credential never seen, named to no org, is held.
        guard.noteDiscordAnswer(URL_, as('clean-token'), answer(200));
        expect(await guard.beforeDiscordCall(URL_, as('clean-token'))).toBeNull();
        expect((await guard.beforeDiscordCall(URL_, as('never-seen')))?.status).toBe(429);
        process.env.LOG_LEVEL = 'silent';
        refreshLogLevel();
        const tripped = lines.filter((l) => l.includes('platform ceiling'));
        expect(tripped).toHaveLength(1);
        // Counts only: no token, no hash of one.
        expect(tripped[0]).not.toMatch(/t0|bot-token|[0-9a-f]{32}/);

        // The hard ceiling: only proven, clean callers pass. An exchange naming no org is held.
        for (; n < guard.DISCORD_INVALID_HARD_CEILING; n++) guard.noteDiscordAnswer(URL_, undefined, answer(401));
        expect(await guard.beforeDiscordCall(URL_, as('clean-token'))).toBeNull();
        expect((await guard.beforeDiscordCall(URL_, as('never-seen')))?.status).toBe(429);
        expect((await guard.beforeDiscordCall(`${API}/oauth2/token`, { method: 'POST' }))?.status).toBe(429);
        // The last resort: every call is held.
        for (; n < guard.DISCORD_INVALID_LAST_RESORT; n++) guard.noteDiscordAnswer(URL_, undefined, answer(401));
        expect((await guard.beforeDiscordCall(URL_, as('clean-token')))?.status).toBe(429);
    });

    it('the window drains: an hour later every caller passes again', async () => {
        vi.useFakeTimers({ now: 50_000_000, toFake: ['Date'] });
        for (let n = 0; n < guard.DISCORD_INVALID_HARD_CEILING; n++) guard.noteDiscordAnswer(URL_, undefined, answer(401));
        expect((await guard.beforeDiscordCall(URL_, as('x')))?.status).toBe(429);
        vi.setSystemTime(50_000_000 + guard.DISCORD_INVALID_WINDOW_MS + 60_000);
        expect(await guard.beforeDiscordCall(URL_, as('x'))).toBeNull();
    });
});

describe('Discord\'s own limits', () => {
    const as = (token: string, method = 'GET'): RequestInit => ({ method, headers: { Authorization: `Bot ${token}` } });

    it('a 429 holds its route for Retry-After; another route and another token pass', async () => {
        guard.noteDiscordAnswer(`${API}/channels/${CHANNEL}/messages`, as('tok', 'POST'), new Response('{}', { status: 429, headers: { 'retry-after': '30' } }));
        const held = await guard.beforeDiscordCall(`${API}/channels/${CHANNEL}/messages`, as('tok', 'POST'));
        expect(held?.status).toBe(429);
        expect(Number(held?.headers.get('retry-after'))).toBeGreaterThanOrEqual(29);
        expect(await guard.beforeDiscordCall(`${API}/channels/${CHANNEL}`, as('tok', 'PATCH'))).toBeNull();
        expect(await guard.beforeDiscordCall(`${API}/channels/${CHANNEL}/messages`, as('other', 'POST'))).toBeNull();
    });

    it('a global 429 holds the whole token', async () => {
        guard.noteDiscordAnswer(`${API}/channels/${CHANNEL}/messages`, as('tok', 'POST'), new Response('{}', { status: 429, headers: { 'retry-after': '20', 'x-ratelimit-global': 'true' } }));
        expect((await guard.beforeDiscordCall(`${API}/guilds/${GUILD}/roles`, as('tok')))?.status).toBe(429);
    });

    it('a bucket answered with Remaining 0 is waited out when short, then the call goes', async () => {
        const sentAt: number[] = [];
        const calls = stubFetch(() => {
            sentAt.push(Date.now());
            return { status: 200, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset-after': '0.05' }, body: { topic: 't' } };
        });
        await d.readChannelTopic('tok', CHANNEL);
        await d.readChannelTopic('tok', CHANNEL);
        expect(calls).toHaveLength(2);
        // The second call left only once the bucket had reset: 50 ms after the first answer was told, which was after it was
        // sent. Measured between the calls, not from when the test asked, which can be late itself.
        expect(sentAt[1] - sentAt[0]).toBeGreaterThanOrEqual(50);
    });

    it('a short wait ends by the guard\'s clock: a timer that ends a millisecond early is waited out, never a 429 of our own', async () => {
        // A timer runs on the event loop's clock, cut to whole milliseconds, so it can end before Date.now() has moved as far.
        vi.useFakeTimers({ now: 20_000_000, toFake: ['setTimeout', 'Date'] });
        const url = `${API}/channels/${CHANNEL}`;
        guard.noteDiscordAnswer(url, as('tok'), new Response('{}', { status: 200, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset-after': '0.05' } }));
        const reset = Date.now() + 50;
        let answer: Response | null | undefined;
        void guard.beforeDiscordCall(url, as('tok')).then((r) => { answer = r; });
        // The guard's pause is now set for 50 ms; Date.now() is put back 1 ms, so the timer ends 1 ms short of the reset.
        vi.setSystemTime(Date.now() - 1);
        await vi.advanceTimersByTimeAsync(50);
        expect(Date.now()).toBe(reset - 1);
        expect(answer).toBeUndefined();
        await vi.advanceTimersByTimeAsync(1);
        expect(Date.now()).toBe(reset);
        expect(answer).toBeNull();
    });

    it('a shared-scope 429 is not counted as invalid', () => {
        guard.noteDiscordAnswer(`${API}/channels/${CHANNEL}/messages`, as('tok', 'POST'), new Response('{}', { status: 429, headers: { 'retry-after': '1', 'x-ratelimit-scope': 'shared' } }));
        expect(guard.discordRestGuardState().invalidInWindow).toBe(0);
    });
});

describe('the OAuth exchange', () => {
    it('an org\'s invalid_client is held without calling Discord; a new secret goes out', async () => {
        const calls = stubFetch(() => ({ status: 401, body: { error: 'invalid_client' } }));
        const org = nextOrg();
        for (let i = 0; i < 20; i++) {
            await expect(d.exchangeCodeForToken('code', 'https://org.myrsi.org/', org)).rejects.toThrow('Discord OAuth failed: invalid_client');
        }
        expect(calls).toHaveLength(1);
        // Another org's exchange still goes to Discord.
        await expect(d.exchangeCodeForToken('code', 'https://other.myrsi.org/', nextOrg())).rejects.toThrow('invalid_client');
        expect(calls).toHaveLength(2);
        h.secrets.DISCORD_CLIENT_SECRET = 'secret-2';
        await expect(d.exchangeCodeForToken('code', 'https://org.myrsi.org/', org)).rejects.toThrow('invalid_client');
        expect(calls).toHaveLength(3);
    });

    it('an invalid_grant (a bad code, not a bad client) is never held', async () => {
        const calls = stubFetch(() => ({ status: 400, body: { error: 'invalid_grant' } }));
        const org = nextOrg();
        for (let i = 0; i < 3; i++) await expect(d.exchangeCodeForToken('code', 'https://org.myrsi.org/', org)).rejects.toThrow('invalid_grant');
        expect(calls).toHaveLength(3);
    });
});

describe('calls in flight count as drawn (re-attack: a concurrent burst)', () => {
    /** A Discord that answers nothing until it is let go, so every call of a burst is in flight at once. */
    function heldDiscord(status: number) {
        let sent = 0;
        let letGo: () => void = () => undefined;
        const gate = new Promise<void>((resolve) => { letGo = resolve; });
        vi.stubGlobal('fetch', vi.fn(async () => {
            sent++;
            await gate;
            return new Response(status === 200 ? '[]' : '{}', { status });
        }));
        return { sent: () => sent, letGo: () => letGo() };
    }
    const URL_ = `${API}/guilds/${GUILD}/channels`;
    const as = (token: string): RequestInit => ({ headers: { Authorization: `Bot ${token}` } });
    /** Lets every admitted call reach the stubbed fetch (the admission awaits nothing longer than a microtask). */
    const settle = () => new Promise<void>((resolve) => { setTimeout(resolve, 0); });

    it('1200 concurrent calls with one bad token put DISCORD_INVALID_PER_CALLER on the wire, never 1200', async () => {
        const discord = heldDiscord(401);
        const org = nextOrg();
        const burst = Array.from({ length: 1200 }, () => d.discordFetch(URL_, as('garbage'), { organizationId: org }));
        await settle();
        expect(discord.sent()).toBe(guard.DISCORD_INVALID_PER_CALLER);
        discord.letGo();
        const answers = await Promise.all(burst);
        expect(answers.filter((r) => !guard.isHeldAnswer(r))).toHaveLength(guard.DISCORD_INVALID_PER_CALLER);
        expect(discord.sent()).toBe(guard.DISCORD_INVALID_PER_CALLER);
        expect(guard.discordRestGuardState().inFlight).toBe(0);
    });

    it('an org\'s many tokens together put at most DISCORD_INVALID_PER_ORG on the wire', async () => {
        const discord = heldDiscord(401);
        const org = nextOrg();
        const burst = Array.from({ length: 40 }, (_, t) => Array.from({ length: 30 }, () => d.discordFetch(URL_, as(`tok-${t}`), { organizationId: org }))).flat();
        await settle();
        expect(discord.sent()).toBe(guard.DISCORD_INVALID_PER_ORG);
        discord.letGo();
        await Promise.all(burst);
        expect(discord.sent()).toBe(guard.DISCORD_INVALID_PER_ORG);
    });

    it('near the last resort, proven tokens bursting from many orgs never take the window past it', async () => {
        const URL_C = `${API}/channels/${CHANNEL}`;
        const room = 10;
        for (let n = 0; n < guard.DISCORD_INVALID_LAST_RESORT - room; n++) guard.noteDiscordAnswer(URL_C, undefined, new Response('{}', { status: 401 }));
        const orgs = Array.from({ length: 60 }, () => nextOrg());
        // Each org's token proven by a 2xx (then reset in Discord: every answer from here is a 401).
        orgs.forEach((org, i) => guard.noteDiscordAnswer(URL_C, as(`proven-${i}`), new Response('[]', { status: 200 }), { organizationId: org }));
        const discord = heldDiscord(401);
        const burst = orgs.flatMap((org, i) => Array.from({ length: 20 }, () => d.discordFetch(URL_, as(`proven-${i}`), { organizationId: org })));
        await settle();
        expect(discord.sent()).toBe(room);
        discord.letGo();
        await Promise.all(burst);
        expect(guard.discordRestGuardState().invalidInWindow).toBe(guard.DISCORD_INVALID_LAST_RESORT);
    });

    it('a call that fails gives its slot back', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed'); }));
        await expect(d.discordFetch(URL_, as('tok'))).rejects.toThrow();
        expect(guard.discordRestGuardState().inFlight).toBe(0);
    });

    it('a burst of directory reads for one org and guild is one read on the wire, forced or not', async () => {
        const discord = heldDiscord(200);
        const org = nextOrg();
        const reads = Array.from({ length: 200 }, (_, i) => d.listGuildChannels(org, { forceRefresh: i % 2 === 0 }));
        await settle();
        discord.letGo();
        const answers = await Promise.all(reads);
        // The list and the guild's name, side by side, once.
        expect(discord.sent()).toBe(2);
        expect(answers.every((a) => a.error === null)).toBe(true);
    });
});

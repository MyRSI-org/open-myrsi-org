import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// =============================================================================
// listGuildChannels — the guild NAME beside the channel list
// =============================================================================
// The setup wizard's alerts step draws `BOT IN "…" · n CHANNELS VISIBLE` from the
// one read that truthfully says the bot is connected: `listGuildChannels` answering
// `error === null`. The name rides that same result, read with ONE extra
// `GET /guilds/{id}` — name only — and is cached with the list for the same 60 s.
// Pins:
//   - exactly one guild GET beside the channels GET; the result carries `guildName`
//     and nothing else of the guild object;
//   - the name is cached with the list (a second call makes no request; forceRefresh
//     re-reads both);
//   - a failed / throwing / malformed name read is `null`, never an error, and never
//     costs the channel list;
//   - `guildName` is non-null ONLY on a successful result (not-configured, a 401 on
//     the channel list, a network failure → null);
//   - the name read is BOUNDED: it goes through discordFetch, so the request
//     carries an AbortSignal (kill: call bare `fetch` in fetchGuildName → red).
//   - the not-configured `error` IS the shared sentinel `DISCORD_BOT_NOT_CONFIGURED_MESSAGE`
//     (lib/discordConfigKeys.ts), the one sentence the wizard's alerts step keys its
//     NOT-CONFIGURED screen on (kill: re-type the literal in lib/discord.ts → red; the
//     client half, alertsCopy.ts, imports the same const).

const h = vi.hoisted(() => ({
    botToken: 'bot-token' as string | null,
    guildId: '123456789012345678' as string | null,
}));

vi.mock('../lib/secrets.js', async () => (await import('./helpers/secretsMock')).withOrgSecrets({
    getOrgSecret: vi.fn(async (_org: string | undefined, key: string) => {
        if (key === 'DISCORD_BOT_TOKEN') return h.botToken;
        if (key === 'DISCORD_GUILD_ID') return h.guildId;
        return null;
    }),
    // The directory reads the token and the guild in one read of the org's own row.
    readBotSecrets: vi.fn(async () => ({ botToken: h.botToken, guildId: h.guildId })),
}));

import { listGuildChannels, DISCORD_FETCH_TIMEOUT_MS } from '../lib/discord';
import { cache } from '../lib/cache';
import { DISCORD_BOT_NOT_CONFIGURED_MESSAGE } from '../lib/discordConfigKeys';

const API = 'https://discord.com/api/v10';
const GUILD = '123456789012345678';

type Route = (init?: RequestInit) => Promise<unknown> | unknown;

const jsonResponse = (status: number, body: unknown) => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
});

/** Like undici: once the request's signal has fired, reading the body throws (discordFetch keeps its timer on the body). */
const abortableJsonResponse = (status: number, body: unknown, signal?: AbortSignal | null) => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => {
        if (signal?.aborted) throw new DOMException('This operation was aborted', 'AbortError');
        return body;
    },
});

const RAW_CHANNELS = [
    { id: '3', name: 'zulu', type: 0, position: 1, parent_id: null },
    { id: '1', name: 'alpha', type: 0, position: 0, parent_id: '9' },
    { id: '4', name: 'a-category', type: 4, position: 0, parent_id: null },
    { id: '2', name: 'news', type: 5, position: 2, parent_id: null },
];

/** A fetch stub routed by exact URL; unknown URLs fail loudly so a stray call is a red test, not a silent pass. */
function stubFetch(routes: Record<string, Route>) {
    const calls: string[] = [];
    const fn = vi.fn(async (input: string | URL, init?: RequestInit) => {
        const url = String(input);
        calls.push(url);
        const route = routes[url];
        if (!route) throw new Error(`unexpected fetch ${url}`);
        return route(init);
    });
    vi.stubGlobal('fetch', fn);
    return { fn, calls };
}

let orgSeq = 0;
const nextOrg = () => `org-guild-name-${++orgSeq}`;

beforeEach(() => {
    h.botToken = 'bot-token';
    h.guildId = GUILD;
    cache.invalidatePrefix('discord_guild_channels:');
});

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

describe('listGuildChannels — guildName', () => {
    it('reads the name with exactly one extra GET /guilds/{id} and carries only the name beside the channels', async () => {
        const { calls } = stubFetch({
            [`${API}/guilds/${GUILD}/channels`]: () => jsonResponse(200, RAW_CHANNELS),
            [`${API}/guilds/${GUILD}`]: () => jsonResponse(200, {
                id: GUILD,
                name: "Jim's Rescue",
                icon: 'abc',
                owner_id: '42',
                roles: [{ id: '1', name: 'Admin' }],
                features: ['COMMUNITY'],
            }),
        });

        const result = await listGuildChannels(nextOrg(), { forceRefresh: true });

        expect(result.error).toBeNull();
        expect(result.guildId).toBe(GUILD);
        expect(result.guildName).toBe("Jim's Rescue");
        // Name only — the rest of the guild object is never carried.
        expect(Object.keys(result).sort()).toEqual(['categories', 'channels', 'error', 'guildId', 'guildName']);
        // The channel list is unchanged by the extra read: filtered (no category), sorted.
        expect(result.channels.map((c) => c.name)).toEqual(['alpha', 'zulu', 'news']);
        expect(calls.filter((u) => u === `${API}/guilds/${GUILD}`)).toHaveLength(1);
        expect(calls.filter((u) => u === `${API}/guilds/${GUILD}/channels`)).toHaveLength(1);
        expect(calls).toHaveLength(2);
    });

    it('sends the bot token on the name read, and the read is BOUNDED (an AbortSignal rides the request)', async () => {
        let auth: string | undefined;
        let nameInit: RequestInit | undefined;
        let listInit: RequestInit | undefined;
        stubFetch({
            [`${API}/guilds/${GUILD}/channels`]: (init) => { listInit = init; return jsonResponse(200, RAW_CHANNELS); },
            [`${API}/guilds/${GUILD}`]: (init) => {
                nameInit = init;
                auth = (init?.headers as Record<string, string> | undefined)?.Authorization;
                return jsonResponse(200, { name: 'Named' });
            },
        });
        await listGuildChannels(nextOrg(), { forceRefresh: true });
        expect(auth).toBe('Bot bot-token');
        // Every outbound Discord call goes through discordFetch's 10 s
        // AbortController; a bare fetch here could hang the wizard's first load.
        expect(nameInit?.signal).toBeInstanceOf(AbortSignal);
        expect(nameInit?.signal?.aborted).toBe(false);
        expect(listInit?.signal).toBeInstanceOf(AbortSignal);
    });

    it('caches the name with the channel list; forceRefresh re-reads both', async () => {
        const org = nextOrg();
        const { calls } = stubFetch({
            [`${API}/guilds/${GUILD}/channels`]: () => jsonResponse(200, RAW_CHANNELS),
            [`${API}/guilds/${GUILD}`]: () => jsonResponse(200, { name: 'Cached Name' }),
        });

        const first = await listGuildChannels(org);
        expect(first.guildName).toBe('Cached Name');
        expect(calls).toHaveLength(2);

        const second = await listGuildChannels(org);
        expect(second).toBe(first);
        expect(second.guildName).toBe('Cached Name');
        expect(calls).toHaveLength(2);

        const third = await listGuildChannels(org, { forceRefresh: true });
        expect(third.guildName).toBe('Cached Name');
        expect(calls).toHaveLength(4);
    });

    it('a non-2xx name read is null and does not cost the channel list', async () => {
        stubFetch({
            [`${API}/guilds/${GUILD}/channels`]: () => jsonResponse(200, RAW_CHANNELS),
            // The body carries a name so a missing `ok` check would wrongly pick it up.
            [`${API}/guilds/${GUILD}`]: () => jsonResponse(500, { name: 'Should not be read', message: 'boom' }),
        });
        const result = await listGuildChannels(nextOrg(), { forceRefresh: true });
        expect(result.error).toBeNull();
        expect(result.channels).toHaveLength(3);
        expect(result.guildName).toBeNull();
    });

    it('a name read that throws is null and does not cost the channel list', async () => {
        stubFetch({
            [`${API}/guilds/${GUILD}/channels`]: () => jsonResponse(200, RAW_CHANNELS),
            [`${API}/guilds/${GUILD}`]: () => { throw new Error('socket hang up'); },
        });
        const result = await listGuildChannels(nextOrg(), { forceRefresh: true });
        expect(result.error).toBeNull();
        expect(result.channels).toHaveLength(3);
        expect(result.guildName).toBeNull();
    });

    it('a malformed or blank name is null', async () => {
        for (const body of [{ name: 42 }, { name: '   ' }, {}, null, 'text']) {
            stubFetch({
                [`${API}/guilds/${GUILD}/channels`]: () => jsonResponse(200, RAW_CHANNELS),
                [`${API}/guilds/${GUILD}`]: () => jsonResponse(200, body),
            });
            const result = await listGuildChannels(nextOrg(), { forceRefresh: true });
            expect(result.error, JSON.stringify(body)).toBeNull();
            expect(result.guildName, JSON.stringify(body)).toBeNull();
            vi.unstubAllGlobals();
        }
    });

    it('a stalled name read never costs the channel list Discord answered at once (its body is read in its own branch)', async () => {
        // discordFetch's 10 s timer bounds the body too, so a list body read only after the name read settles would be
        // aborted by the time a stalled name read gave up (kill: read the list's body after the Promise.all → red).
        vi.useFakeTimers();
        stubFetch({
            [`${API}/guilds/${GUILD}/channels`]: (init) => abortableJsonResponse(200, RAW_CHANNELS, init?.signal),
            [`${API}/guilds/${GUILD}`]: (init) => new Promise((_resolve, reject) => {
                init?.signal?.addEventListener('abort', () => reject(new DOMException('This operation was aborted', 'AbortError')));
            }),
        });
        const pending = listGuildChannels(nextOrg(), { forceRefresh: true });
        await vi.advanceTimersByTimeAsync(DISCORD_FETCH_TIMEOUT_MS + 50);
        const result = await pending;
        expect(result.error).toBeNull();
        expect(result.channels.map((c) => c.name)).toEqual(['alpha', 'zulu', 'news']);
        expect(result.guildName).toBeNull();
    });

    it('trims the name', async () => {
        stubFetch({
            [`${API}/guilds/${GUILD}/channels`]: () => jsonResponse(200, RAW_CHANNELS),
            [`${API}/guilds/${GUILD}`]: () => jsonResponse(200, { name: '  Padded  ' }),
        });
        const result = await listGuildChannels(nextOrg(), { forceRefresh: true });
        expect(result.guildName).toBe('Padded');
    });
});

describe('listGuildChannels — guildName is null on every non-success result', () => {
    it('not configured: no Discord call at all, guildName null, and the error IS the shared sentinel', async () => {
        h.botToken = null;
        const { calls } = stubFetch({});
        const result = await listGuildChannels(nextOrg(), { forceRefresh: true });
        // Parity with the wizard (alertsCopy.ts keys NOT-CONFIGURED on this exact string):
        // strict equality with the ONE const, not a regex — a reworded server literal
        // would otherwise show LIST UNAVAILABLE for a bot that was never connected.
        expect(result.error).toBe(DISCORD_BOT_NOT_CONFIGURED_MESSAGE);
        expect(result.guildId).toBeNull();
        expect(result.guildName).toBeNull();
        expect(calls).toHaveLength(0);
    });

    it('a missing guild id (token present) is the same not-configured sentinel', async () => {
        h.guildId = null;
        const { calls } = stubFetch({});
        const result = await listGuildChannels(nextOrg(), { forceRefresh: true });
        expect(result).toEqual({ channels: [], error: DISCORD_BOT_NOT_CONFIGURED_MESSAGE, guildId: null, guildName: null });
        expect(calls).toHaveLength(0);
    });

    it('a failed channel list (401) carries error + null name even when the guild read answered', async () => {
        stubFetch({
            [`${API}/guilds/${GUILD}/channels`]: () => jsonResponse(401, { message: 'Unauthorized' }),
            [`${API}/guilds/${GUILD}`]: () => jsonResponse(200, { name: 'Answered Anyway' }),
        });
        const result = await listGuildChannels(nextOrg(), { forceRefresh: true });
        expect(result.error).toMatch(/invalid or has expired/i);
        expect(result.channels).toEqual([]);
        expect(result.guildId).toBe(GUILD);
        expect(result.guildName).toBeNull();
    });

    it('a channel-list network failure carries the generic error + null name', async () => {
        stubFetch({
            [`${API}/guilds/${GUILD}/channels`]: () => { throw new Error('ECONNRESET'); },
            [`${API}/guilds/${GUILD}`]: () => jsonResponse(200, { name: 'Answered Anyway' }),
        });
        const result = await listGuildChannels(nextOrg(), { forceRefresh: true });
        expect(result.error).toMatch(/could not reach/i);
        expect(result.guildName).toBeNull();
    });

    it('an unresolved org answers without touching Discord', async () => {
        const { calls } = stubFetch({});
        const result = await listGuildChannels('');
        expect(result).toEqual({ channels: [], error: 'Organization not resolved.', guildId: null, guildName: null });
        expect(calls).toHaveLength(0);
    });

    it('the invariant: guildName is set only when error is null', async () => {
        const scenarios: Array<() => Record<string, Route>> = [
            () => ({
                [`${API}/guilds/${GUILD}/channels`]: () => jsonResponse(200, RAW_CHANNELS),
                [`${API}/guilds/${GUILD}`]: () => jsonResponse(200, { name: 'Ok' }),
            }),
            () => ({
                [`${API}/guilds/${GUILD}/channels`]: () => jsonResponse(403, { message: 'Missing Access' }),
                [`${API}/guilds/${GUILD}`]: () => jsonResponse(200, { name: 'Ok' }),
            }),
            () => ({
                [`${API}/guilds/${GUILD}/channels`]: () => jsonResponse(500, { message: 'oops' }),
                [`${API}/guilds/${GUILD}`]: () => jsonResponse(200, { name: 'Ok' }),
            }),
        ];
        for (const routes of scenarios) {
            stubFetch(routes());
            const result = await listGuildChannels(nextOrg(), { forceRefresh: true });
            expect(result.guildName === null || result.error === null).toBe(true);
            if (result.error !== null) expect(result.guildName).toBeNull();
            vi.unstubAllGlobals();
        }
    });
});

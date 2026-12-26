// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { FakeVoiceDb } from './fixtures/commsVoiceDb';

// =============================================================================
// The guild's directory and the voice minute's sight read the org's bot settings ONCE on a cache miss (readBotSecrets; one
// discordConfig row), never three getOrgSecret reads of five blobs each. The REAL lib/secrets.ts over the voice fixture's settings,
// the real lib/discord.ts on the fake Discord REST.
//   - a cold sight read: one settings statement, naming discordConfig alone; a warm one: none, and nothing sent to Discord;
//   - a settings read that FAILED is its own words, never "not configured", and is not cached: the next asker reads again.
//   - no discordConfig of its own is "not configured" whatever the platform env holds (getOrgSecret's rule: never borrowed);
//   - the cache's TTL is a little over the voice minute, so a minute that runs a few ms late finds the last read every other minute.
// =============================================================================

const h = vi.hoisted(() => ({ db: null as unknown as FakeVoiceDb }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeVoiceDb } = await import('./fixtures/commsVoiceDb');
    h.db = makeVoiceDb();
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});

const { makeFakeDiscord, route } = await import('./helpers/fakeDiscordRest');
const discord = makeFakeDiscord();
vi.stubGlobal('fetch', discord.fetch);

const { listGuildChannels, readOpenGuildChannels, BOT_SETTINGS_UNREAD_WORDS, GUILD_CHANNELS_TTL_MS } = await import('../lib/discord');
const { DISCORD_BOT_NOT_CONFIGURED_MESSAGE } = await import('../lib/discordConfigKeys');
const { BINDINGS_EVERY_MS } = await import('../lib/discordGateway/voiceState');
const { encryptConfigSecrets } = await import('../lib/crypto');
const { cache } = await import('../lib/cache');
const W = await import('./fixtures/commsVoiceWorld');
const { ORG } = W;

const GUILD = '900000000000000001';
const VIEW = 1n << 10n;
const CHANNELS = [
    { id: '700000000000000001', name: 'hangar', type: 2, position: 1, parent_id: null, permission_overwrites: [] },
    { id: '700000000000000002', name: 'ops-chat', type: 0, position: 2, parent_id: null, permission_overwrites: [] },
];

const settingsReads = () => h.db.calls.filter((c) => c.table === 'settings' && c.verb === 'select');
const discordGets = (path: RegExp) => discord.sent().filter((r) => r.method === 'GET' && path.test(r.path));

function seedBot(): void {
    h.db.tables.settings = [
        ...h.db.tables.settings.filter((r) => !(r.organization_id === ORG && r.key === 'discordConfig')),
        { organization_id: ORG, key: 'discordConfig', value: encryptConfigSecrets('discordConfig', { botToken: 'bot-token-of-the-org', guildId: GUILD }) },
    ];
}

beforeEach(() => {
    W.seedWorld(h.db);
    seedBot();
    h.db.tables.rank_mappings = [];
    cache.clear();
    discord.clear();
    discord.on(
        route('GET', /^\/guilds\/\d+\/channels$/, () => ({ status: 200, json: CHANNELS })),
        route('GET', /^\/guilds\/\d+\/roles$/, () => ({ status: 200, json: [{ id: GUILD, permissions: String(VIEW) }] })),
        route('GET', /^\/guilds\/\d+$/, () => ({ status: 200, json: { name: 'Test Guild' } })),
    );
    h.db.calls.length = 0;
});
afterEach(() => { vi.restoreAllMocks(); });

describe('one settings read a miss', () => {
    it('a cold sight read reads the org\'s discordConfig row once; a warm one reads nothing and sends nothing', async () => {
        const open = await readOpenGuildChannels(ORG);
        expect(open && [...open].sort()).toEqual(['700000000000000001', '700000000000000002']);
        // Before: three getOrgSecret reads (the list's token and guild, the roles' token), each of five blobs.
        expect(settingsReads()).toHaveLength(1);
        expect(settingsReads()[0].filters).toEqual([['eq', 'organization_id', ORG], ['in', 'key', ['discordConfig']]]);
        expect(discordGets(/\/channels$/)).toHaveLength(1);
        expect(discordGets(/\/roles$/)).toHaveLength(1);
        h.db.calls.length = 0;
        const sent = discord.sent().length;
        await readOpenGuildChannels(ORG);
        expect(settingsReads()).toHaveLength(0);
        expect(discord.sent()).toHaveLength(sent);
    });

    it('a settings read that failed is its own words, never "not configured", and the next asker reads again', async () => {
        h.db.failNext.push({ table: 'settings', verb: 'select' });
        const failed = await listGuildChannels(ORG);
        expect(failed).toEqual({ channels: [], error: BOT_SETTINGS_UNREAD_WORDS, guildId: null, guildName: null });
        expect(failed.error).not.toBe(DISCORD_BOT_NOT_CONFIGURED_MESSAGE);
        expect(discord.sent()).toHaveLength(0);
        // Not cached: read again at once, and listed.
        const listed = await listGuildChannels(ORG);
        expect(listed.error).toBeNull();
        expect(listed.channels.map((c) => c.id)).toEqual(['700000000000000001', '700000000000000002']);
        expect(settingsReads()).toHaveLength(2);
    });

    it('the sight with a failed settings read is could-not-tell (null), and is not held', async () => {
        h.db.failNext.push({ table: 'settings', verb: 'select' });
        expect(await readOpenGuildChannels(ORG)).toBeNull();
        expect(await readOpenGuildChannels(ORG)).not.toBeNull();
    });

    it('nothing saved: the bot in the server settings is used; with neither it is not configured and nothing is sent', async () => {
        h.db.tables.settings = h.db.tables.settings.filter((r) => !(r.organization_id === ORG && r.key === 'discordConfig'));
        expect(await listGuildChannels(ORG)).toEqual({ channels: [], error: DISCORD_BOT_NOT_CONFIGURED_MESSAGE, guildId: null, guildName: null });
        expect(await readOpenGuildChannels(ORG)).toBeNull();
        expect(discord.sent()).toHaveLength(0);
        cache.clear();
        vi.stubEnv('DISCORD_BOT_TOKEN', 'bot-token-of-the-server');
        vi.stubEnv('DISCORD_GUILD_ID', GUILD);
        try {
            expect((await listGuildChannels(ORG)).channels.map((c) => c.name)).toEqual(['hangar', 'ops-chat']);
        } finally {
            vi.unstubAllEnvs();
        }
    });
});

describe('the TTL a little over the voice minute', () => {
    it('is longer than the minute and shorter than two', () => {
        expect(GUILD_CHANNELS_TTL_MS).toBeGreaterThan(BINDINGS_EVERY_MS);
        expect(GUILD_CHANNELS_TTL_MS).toBeLessThan(2 * BINDINGS_EVERY_MS);
    });

    it('ten voice minutes, each a few ms late: Discord and the settings are read every other minute (before: every minute)', async () => {
        let t = Date.now();
        vi.spyOn(Date, 'now').mockImplementation(() => t);
        for (let minute = 0; minute < 10; minute++) {
            expect(await readOpenGuildChannels(ORG)).not.toBeNull();
            t += BINDINGS_EVERY_MS + 5;
        }
        expect(discordGets(/\/channels$/)).toHaveLength(5);
        expect(discordGets(/\/roles$/)).toHaveLength(5);
        expect(settingsReads()).toHaveLength(5);
    });
});

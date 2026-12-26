// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// =============================================================================
// A rank mapping's discord_role_id was stored as sent and placed in `DELETE /guilds/<g>/members/<m>/roles/<here>` called
// with the org's bot, so a holder of admin:config:discord could steer the bot: `.` there is a kick, `./././channels/<id>`
// deletes a channel. Two halves.
//   - every write that stores a Discord id refuses a value that is not one;
//   - every address the bot calls refuses one that is stored, before any request, and answers its own failure.
// The REAL lib/discord.ts with `fetch` recorded; the REAL writers over a recorded store.
// =============================================================================

const GUILD = '111111111111111111';
const MEMBER = '222222222222222222';
const ROLE = '333333333333333333';
const CHANNEL = '444444444444444444';
const MESSAGE = '555555555555555555';
const EVENT = '666666666666666666';
const HOSTILE = [
    '..', '.', '../..', '../../channels/444444444444444444', '222222222222222222/ban', `${ROLE}/../../..`, `${ROLE}?reason=x`, `${ROLE}#`, `${ROLE}%2f..`, '%2e%2e',
    '@me', `${ROLE} `, `\n${ROLE}`, '\\..\\..', '12345', '123456789012345678901', '１１１１１１１１１１１１１１１１１１', '', ' ',
];

const h = vi.hoisted(() => ({
    secrets: {} as Record<string, string | null>,
    writes: [] as { table: string; verb: string; payload: unknown }[],
    rows: {} as Record<string, unknown>,
    sent: [] as { url: string; method: string }[],
}));

vi.mock('../lib/secrets', async () => (await import('./helpers/secretsMock')).withOrgSecrets({
    getOrgSecret: async (_o: string, k: string) => h.secrets[k] ?? null,
    readBotSecrets: async () => ({ botToken: h.secrets.DISCORD_BOT_TOKEN ?? null, guildId: h.secrets.DISCORD_GUILD_ID ?? null }),
}));
vi.mock('../lib/secrets.js', async () => (await import('./helpers/secretsMock')).withOrgSecrets({
    getOrgSecret: async (_o: string, k: string) => h.secrets[k] ?? null,
    readBotSecrets: async () => ({ botToken: h.secrets.DISCORD_BOT_TOKEN ?? null, guildId: h.secrets.DISCORD_GUILD_ID ?? null }),
}));
vi.mock('../lib/supabaseServer.js', () => {
    const from = (table: string) => {
        const b: Record<string, unknown> = {};
        let verb = 'select';
        for (const m of ['select', 'eq', 'neq', 'is', 'in', 'or', 'order', 'limit', 'gt', 'lt', 'not', 'range', 'single', 'filter']) b[m] = () => b;
        for (const v of ['insert', 'update', 'upsert', 'delete']) b[v] = (payload: unknown) => { verb = v; h.writes.push({ table, verb: v, payload }); return b; };
        b.maybeSingle = async () => ({ data: h.rows[table] ?? null, error: null });
        b.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve({ data: verb === 'select' ? (h.rows[table] ? [h.rows[table]] : []) : [{}], error: null, count: 0 }).then(res, rej);
        return b;
    };
    return {
        supabase: { from },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});

const discord = await import('../lib/discord');
const { isDiscordId } = await import('../lib/discordConfigKeys');

beforeEach(() => {
    h.secrets = { DISCORD_BOT_TOKEN: 'bot-token', DISCORD_GUILD_ID: GUILD };
    h.writes = [];
    h.rows = {};
    h.sent = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { method?: string }) => {
        h.sent.push({ url: String(url), method: init?.method ?? 'GET' });
        return new Response(JSON.stringify({ id: MESSAGE, channels: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }));
    process.env.DISCORD_BOT_TOKEN = 'platform-token';
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); delete process.env.DISCORD_BOT_TOKEN; });

/** Runs it to its end, its queue's pauses skipped; a throw is its own answer. */
async function run(fn: () => Promise<unknown>): Promise<unknown> {
    vi.useFakeTimers();
    const p = fn().then((v) => v, (e: unknown) => e);
    await vi.advanceTimersByTimeAsync(3_000);
    return await p;
}

/** Every exported call that places an id in an address, by the ids it takes. The guild is the stored secret. */
const CALLS: { name: string; ids: string[]; guild?: boolean; go: (...ids: string[]) => Promise<unknown> }[] = [
    { name: 'getDiscordMember', ids: [MEMBER], guild: true, go: (m) => discord.getDiscordMember(m, 'org') },
    { name: 'getDiscordUserById', ids: [MEMBER], go: (m) => discord.getDiscordUserById(m, 'org') },
    { name: 'getDiscordRoles', ids: [], guild: true, go: () => discord.getDiscordRoles('org') },
    { name: 'addMemberRole', ids: [MEMBER, ROLE], guild: true, go: (m, r) => discord.addMemberRole(m, r, 'org') },
    { name: 'removeMemberRole', ids: [MEMBER, ROLE], guild: true, go: (m, r) => discord.removeMemberRole(m, r, 'org') },
    { name: 'sendDiscordChannelMessage', ids: [CHANNEL], go: (c) => discord.sendDiscordChannelMessage(c, { content: 'x' }, 'org') },
    { name: 'sendDiscordDirectMessage', ids: [MEMBER], go: (m) => discord.sendDiscordDirectMessage('org', m, null, { content: 'x' } as never) },
    { name: 'editDiscordChannelMessage', ids: [CHANNEL, MESSAGE], go: (c, m) => discord.editDiscordChannelMessage(c, m, {}, 'org') },
    { name: 'deleteDiscordChannelMessage', ids: [CHANNEL, MESSAGE], go: (c, m) => discord.deleteDiscordChannelMessage(c, m, 'org') },
    { name: 'addMessageReactions', ids: [CHANNEL, MESSAGE], go: (c, m) => discord.addMessageReactions(c, m, ['x'], 'org') },
    { name: 'listGuildChannels', ids: [], guild: true, go: () => discord.listGuildChannels('org', { forceRefresh: true }) },
    { name: 'createGuildScheduledEvent', ids: [], guild: true, go: () => discord.createGuildScheduledEvent({ name: 'x', scheduledStart: 'x', scheduledEnd: 'x', locationUrl: 'x', organizationId: 'org' } as never) },
    { name: 'updateGuildScheduledEvent', ids: [EVENT], guild: true, go: (e) => discord.updateGuildScheduledEvent(e, 'org', { name: 'x' }) },
    { name: 'deleteGuildScheduledEvent', ids: [EVENT], guild: true, go: (e) => discord.deleteGuildScheduledEvent(e, 'org') },
    { name: 'listReactionUsers', ids: [CHANNEL, MESSAGE, MEMBER], go: (c, m, a) => discord.listReactionUsers('t', c, m, 'x', a, 10) },
    { name: 'putGuildCommands', ids: [MEMBER, GUILD], go: (a, g) => discord.putGuildCommands('t', a, g, []) },
    { name: 'readBotGuildChecklist', ids: [GUILD, MEMBER], go: (g, m) => discord.readBotGuildChecklist('t', g, m) },
    { name: 'setMemberVoiceChannel', ids: [GUILD, MEMBER], go: (g, m) => discord.setMemberVoiceChannel('t', g, m, null) },
    { name: 'createGuildVoiceChannel', ids: [GUILD], go: (g) => discord.createGuildVoiceChannel('t', g, 'x', null) },
    { name: 'deleteGuildChannel', ids: [CHANNEL], go: (c) => discord.deleteGuildChannel('t', c) },
    { name: 'renameGuildChannel', ids: [CHANNEL], go: (c) => discord.renameGuildChannel('t', c, 'x') },
    { name: 'setChannelTopic', ids: [CHANNEL], go: (c) => discord.setChannelTopic('t', c, 'x') },
    { name: 'readChannelTopic', ids: [CHANNEL], go: (c) => discord.readChannelTopic('t', c) },
    { name: 'postBotMessage', ids: [CHANNEL], go: (c) => discord.postBotMessage('t', c, 'x') },
    { name: 'readBotMessage', ids: [CHANNEL, MESSAGE], go: (c, m) => discord.readBotMessage('t', c, m) },
];

describe('no stored value steers the bot', () => {
    it.each(CALLS)('$name: no request is made for an id that is not one, and the good ids make one', async ({ ids, guild, go }) => {
        for (let at = 0; at < ids.length; at += 1) {
            for (const bad of HOSTILE) {
                await run(() => go(...ids.map((id, i) => (i === at ? bad : id))));
                expect(h.sent, `argument ${at}: ${JSON.stringify(bad)}`).toEqual([]);
            }
        }
        if (guild) {
            for (const bad of HOSTILE) {
                h.secrets.DISCORD_GUILD_ID = bad;
                await run(() => go(...ids));
                expect(h.sent, `guild: ${JSON.stringify(bad)}`).toEqual([]);
            }
            h.secrets.DISCORD_GUILD_ID = GUILD;
        }
        await run(() => go(...ids));
        expect(h.sent.length).toBeGreaterThan(0);
        for (const { url } of h.sent) {
            // What was asked is what leaves: nothing in it is normalised away.
            expect(new URL(url).href).toBe(url);
            expect(url.startsWith('https://discord.com/api/v10/')).toBe(true);
        }
    });

    it('what they answer is their own failure, in words, never a success', async () => {
        expect(await run(() => discord.sendDiscordChannelMessage('..', {}, 'org'))).toMatchObject({ error: expect.stringContaining('not a Discord channel id') });
        expect(await run(() => discord.editDiscordChannelMessage(CHANNEL, '..', {}, 'org'))).toMatchObject({ ok: false, error: expect.stringContaining('not a Discord channel id') });
        expect(await run(() => discord.removeMemberRole(MEMBER, '..', 'org'))).toBe(false);
        expect(await run(() => discord.addMemberRole(MEMBER, '..', 'org'))).toBe(false);
        h.secrets.DISCORD_GUILD_ID = '..';
        expect(await run(() => discord.getDiscordRoles('org'))).toMatchObject({ message: expect.stringContaining('not a Discord id') });
    });

    it('tripwire: a Discord address is built with a value only through the tag (or behind the bot half\'s own checks)', () => {
        const src = readFileSync(join(__dirname, '../lib/discord.ts'), 'utf8');
        const raw = [...src.matchAll(/`\$\{API_ENDPOINT\}[^`]*`/g)].map((m) => m[0]);
        expect(raw).toEqual(['`${API_ENDPOINT}${path}`', '`${API_ENDPOINT}${path}`']);
        const named: string[] = [];
        const walk = (dir: string) => {
            for (const e of readdirSync(join(__dirname, '..', dir), { withFileTypes: true })) {
                const path = `${dir}/${e.name}`;
                if (e.isDirectory()) walk(path);
                else if (e.name.endsWith('.ts') && readFileSync(join(__dirname, '..', path), 'utf8').includes('discord.com/api/')) named.push(path);
            }
        };
        for (const dir of ['lib', 'api']) walk(dir);
        // reply.ts answers one interaction with the webhook Discord signed for it; socket.ts asks for the gateway's address.
        // who.ts asks for a token and for its owner, before the app is open: two fixed addresses, no value in either.
        expect(named.sort()).toEqual(['lib/commsBot/reply.ts', 'lib/discord.ts', 'lib/discordGateway/socket.ts', 'lib/setup/who.ts']);
    });
});

describe('every write that stores a Discord id refuses one that is not', () => {
    const REFUSED = HOSTILE.filter((v) => v.trim() !== '' && v.trim() !== ROLE);
    // A number, an object: what JSON can carry besides a string.
    const ODD: unknown[] = [12345, { a: 1 }, ['..'], true, Number(GUILD), [GUILD]];

    it('a rank mapping', async () => {
        const { updateRankMapping } = await import('../lib/db/system');
        h.rows = { ranks: { id: 31 } };
        for (const bad of [...REFUSED, ...ODD]) {
            await expect(updateRankMapping(bad as string, 31, 'org', null, 7), JSON.stringify(bad)).rejects.toThrow(/Invalid Discord ID/);
        }
        for (const none of ['', ' ', null, undefined]) await expect(updateRankMapping(none as string, 31, 'org', null, 7)).rejects.toThrow('Choose a Discord role to map.');
        // A save records its writer, so one with none is refused before anything is written.
        await expect(updateRankMapping(ROLE, 31, 'org')).rejects.toThrow(/who is making this change/);
        expect(h.writes).toEqual([]);

        await updateRankMapping(ROLE, 31, 'org', null, 7);
        expect(h.writes).toEqual([{ table: 'rank_mappings', verb: 'upsert', payload: { discord_role_id: ROLE, rank_id: 31, role_id: null, organization_id: 'org', written_by: 7 } }]);
        // A bad row from before the rule can be taken away.
        h.writes = [];
        await updateRankMapping('..', '', 'org');
        expect(h.writes).toEqual([{ table: 'rank_mappings', verb: 'delete', payload: undefined }]);
    });

    it("the 's server and application ids, and every channel and role the config holds", async () => {
        const { updateDiscordSettings } = await import('../lib/db/system');
        const { TENANT_WRITABLE_DISCORD_KEYS } = await import('../lib/discordConfigKeys');
        h.rows = { settings: { value: { guildId: 'legacy junk' } } };
        for (const key of ['guildId', 'clientId', ...TENANT_WRITABLE_DISCORD_KEYS]) {
            for (const bad of REFUSED) {
                await expect(updateDiscordSettings({ [key]: bad, botToken: 't' }, 'org', { allowCredentials: true }), `${key} ${JSON.stringify(bad)}`).rejects.toThrow(/Invalid Discord ID/);
                if (key !== 'guildId' && key !== 'clientId') await expect(updateDiscordSettings({ [key]: bad }, 'org'), `${key} tenant`).rejects.toThrow(/Invalid Discord ID/);
            }
        }
        expect(h.writes).toEqual([]);
        // What did not change is not judged: a legacy value never blocks another field, and the addresses refuse it.
        await updateDiscordSettings({ guildId: 'legacy junk', intelChannelId: CHANNEL }, 'org', { allowCredentials: true });
        await updateDiscordSettings({ guildId: GUILD }, 'org', { allowCredentials: true });
        expect(h.writes).toHaveLength(2);
    });

    it('a padded id is stored as an address takes it, whichever door wrote it, and the bot calls with it', async () => {
        const { updateDiscordSettings } = await import('../lib/db/system');
        const { TENANT_WRITABLE_DISCORD_KEYS } = await import('../lib/discordConfigKeys');
        const stored = () => (h.writes.at(-1)?.payload as { value: Record<string, unknown> }).value;
        for (const padded of [` ${GUILD}`, `${GUILD} `, `\t${GUILD}\n`, `\u00a0${GUILD}\r\n`]) {
            for (const key of ['guildId', 'clientId', ...TENANT_WRITABLE_DISCORD_KEYS]) {
                h.rows = { settings: { value: { guildId: CHANNEL, clientId: CHANNEL, kept: 'as it was' } } };
                await updateDiscordSettings({ [key]: padded, enabled: true }, 'org', { allowCredentials: true });
                expect(stored(), `${key} ${JSON.stringify(padded)}`).toEqual({ guildId: CHANNEL, clientId: CHANNEL, kept: 'as it was', enabled: true, [key]: GUILD });
                expect(isDiscordId(stored()[key])).toBe(true);
                if (key === 'guildId' || key === 'clientId') continue;
                await updateDiscordSettings({ [key]: padded }, 'org');
                expect(stored()[key], `${key} tenant`).toBe(GUILD);
            }
            // What the save stored is what the bot's address takes.
            await updateDiscordSettings({ guildId: padded }, 'org', { allowCredentials: true });
            h.secrets.DISCORD_GUILD_ID = stored().guildId as string;
            h.sent = [];
            await run(() => discord.getDiscordRoles('org'));
            expect(h.sent.map((s) => s.url)).toEqual([`https://discord.com/api/v10/guilds/${GUILD}/roles`]);
        }
    });

    it('a clear is stored as one, an unchanged id as it was, and a number or a list is refused', async () => {
        const { updateDiscordSettings } = await import('../lib/db/system');
        h.rows = { settings: { value: { guildId: ROLE, intelChannelId: CHANNEL } } };
        await updateDiscordSettings({ guildId: '  ', intelChannelId: CHANNEL }, 'org', { allowCredentials: true });
        expect((h.writes.at(-1)?.payload as { value: unknown }).value).toEqual({ guildId: null, intelChannelId: CHANNEL });
        h.writes = [];
        for (const odd of ODD) {
            await expect(updateDiscordSettings({ guildId: odd }, 'org', { allowCredentials: true }), JSON.stringify(odd)).rejects.toThrow(/Invalid Discord ID/);
            await expect(updateDiscordSettings({ eamChannelId: odd }, 'org'), `${JSON.stringify(odd)} tenant`).rejects.toThrow(/Invalid Discord ID/);
        }
        expect(h.writes).toEqual([]);
    });

    it('a wizard org is refused its ids before anything is created', async () => {
        const { assertDiscordConfigIds } = await import('../lib/discordConfigKeys');
        expect(() => assertDiscordConfigIds({ guildId: '..' })).toThrow(/Invalid Discord ID for the server/);
        expect(() => assertDiscordConfigIds({ clientId: 'x' })).toThrow(/the application/);
        expect(() => assertDiscordConfigIds(undefined)).not.toThrow();
        expect(() => assertDiscordConfigIds({ guildId: '', botToken: 'not an id' })).not.toThrow();
    });
});

describe('the shape', () => {
    it('17 to 20 ASCII digits and nothing else', () => {
        for (const bad of [...HOSTILE, null, undefined, Number(GUILD), {}, []]) expect(isDiscordId(bad), JSON.stringify(bad)).toBe(false);
        for (const good of [GUILD, '11111111111111111', '11111111111111111111']) expect(isDiscordId(good)).toBe(true);
    });
});

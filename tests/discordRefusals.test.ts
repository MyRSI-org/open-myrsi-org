// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// =============================================================================
// What Discord answers when it refuses: its words reach nobody and no log, a Discord id is in no log line, and what a caller is told is
// ours. Every call of lib/discord.ts that reads a refusal, driven with a refusal that carries words and ids.
// =============================================================================

const h = vi.hoisted(() => ({ lines: [] as unknown[], status: 400, body: '' as string }));
vi.mock('../lib/log.js', () => {
    const take = (level: string) => (msg: string, fields?: unknown) => { h.lines.push({ level, msg, fields }); };
    const log: Record<string, unknown> = { debug: take('debug'), info: take('info'), warn: take('warn'), error: take('error') };
    log.child = () => log;
    return { log };
});
vi.mock('../lib/secrets.js', async () => (await import('./helpers/secretsMock')).withOrgSecrets({ getOrgSecret: async (_o: unknown, key: string) => ({
    DISCORD_BOT_TOKEN: 'bot-token', DISCORD_GUILD_ID: '123456789012345678', DISCORD_CLIENT_ID: '223456789012345678', DISCORD_CLIENT_SECRET: 'the-secret',
} as Record<string, string>)[key] ?? null }));

const d = await import('../lib/discord');
const { cache } = await import('../lib/cache');

const ORG = '11111111-1111-4111-8111-111111111111';
const [USER, ROLE, CHANNEL, MESSAGE, EVENT] = ['323456789012345678', '423456789012345678', '523456789012345678', '623456789012345678', '723456789012345678'];
const WORDS = 'Upstream says hello';
const refusal = (over: Record<string, unknown> = {}) => JSON.stringify({
    code: 50035, message: `${WORDS} to ${USER}`, error: `${WORDS}`, error_description: `${WORDS} ${CHANNEL}`,
    errors: { name: { _errors: [{ code: 'BASE_TYPE_BAD_LENGTH', message: `${WORDS} must be short` }] }, scheduled_start_time: { _errors: [{ message: WORDS }] } }, ...over,
});

beforeEach(() => {
    h.lines.length = 0;
    h.status = 400;
    h.body = refusal();
    cache.clear();
    process.env.DISCORD_BOT_TOKEN = 'platform-token';
    vi.stubGlobal('fetch', async () => new Response(h.body, { status: h.status, headers: { 'content-type': 'application/json' } }));
    vi.useFakeTimers({ toFake: ['setTimeout'] });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); delete process.env.DISCORD_BOT_TOKEN; });

/** What a call answered or threw, as text; the role queue's spacing runs out at once. */
async function said(call: () => Promise<unknown>): Promise<string> {
    const p = call().then((v) => JSON.stringify(v ?? null), (e: unknown) => `threw ${(e as Error).message}`);
    await vi.advanceTimersByTimeAsync(3000);
    return p;
}

const event = { name: 'n', scheduledStart: '2026-12-01T00:00:00Z', scheduledEnd: '2026-12-01T01:00:00Z', locationUrl: 'https://org.myrsi.org', organizationId: ORG };
const CALLS: [string, () => Promise<unknown>][] = [
    ['exchangeCodeForToken', () => d.exchangeCodeForToken('code', 'https://org.myrsi.org/', ORG)],
    ['getDiscordUser', () => d.getDiscordUser('t')],
    ['getDiscordMember', () => d.getDiscordMember(USER, ORG)],
    ['getDiscordUserById', () => d.getDiscordUserById(USER, ORG)],
    ['getDiscordRoles', () => d.getDiscordRoles(ORG)],
    ['addMemberRole', () => d.addMemberRole(USER, ROLE, ORG)],
    ['removeMemberRole', () => d.removeMemberRole(USER, ROLE, ORG)],
    ['sendDiscordChannelMessage', () => d.sendDiscordChannelMessage(CHANNEL, { content: 'x' }, ORG)],
    ['editDiscordChannelMessage', () => d.editDiscordChannelMessage(CHANNEL, MESSAGE, { content: 'x' }, ORG)],
    ['deleteDiscordChannelMessage', () => d.deleteDiscordChannelMessage(CHANNEL, MESSAGE, ORG)],
    ['addMessageReactions', () => d.addMessageReactions(CHANNEL, MESSAGE, ['x'], ORG)],
    ['listGuildChannels', () => d.listGuildChannels(ORG, { forceRefresh: true })],
    ['createGuildScheduledEvent', () => d.createGuildScheduledEvent(event)],
    ['updateGuildScheduledEvent', () => d.updateGuildScheduledEvent(EVENT, ORG, { name: 'n' })],
    ['deleteGuildScheduledEvent', () => d.deleteGuildScheduledEvent(EVENT, ORG)],
];

describe('a refusal from Discord', () => {
    it.each(CALLS)('%s: neither its words nor an id reaches the log or the caller', async (name, call) => {
        for (const [status, body] of [[400, refusal()], [403, refusal({ code: 50001 })], [404, refusal({ code: 10003 })], [429, refusal()], [503, refusal()], [502, `<html>${WORDS} ${USER}</html>`]] as const) {
            h.status = status;
            h.body = body;
            cache.clear();
            h.lines.length = 0;
            const answer = await said(call);
            const logged = JSON.stringify(h.lines);
            expect(`${answer} ${logged}`, `${name} ${status}`).not.toContain(WORDS);
            expect(logged, `${name} ${status}`).not.toMatch(/(?<![0-9A-Za-z])[0-9]{17,20}(?![0-9A-Za-z])/);
            expect(logged, `${name} ${status}`).not.toMatch(/bot-token|platform-token|the-secret/);
        }
    });

    it.each<[number, unknown, string]>([
        [401, { code: 0 }, 'Discord rejected the bot token.'],
        [403, { code: 50001 }, 'The Discord bot cannot see that channel.'],
        [403, { code: 50013 }, 'The Discord bot is not allowed to do that there.'],
        [404, { code: 10003 }, 'Discord no longer has that channel.'],
        [404, { code: 10008 }, 'Discord no longer has that message.'],
        [429, { code: 0 }, 'Discord is limiting requests. Try again shortly.'],
        [400, { code: 50035 }, 'Discord could not take what was sent. Check what was entered (its length, its time and its links) and try again.'],
        [400, { code: 30038 }, 'The Discord server has too many scheduled events still to come. Remove one in Discord, then try again.'],
        [400, { code: 'constructor' }, 'Discord refused the request (HTTP 400).'],
        [500, {}, 'Discord is having issues (HTTP 500). Try again shortly.'],
        [502, '<html>a proxy page</html>', 'Discord is having issues (HTTP 502). Try again shortly.'],
        [403, '', 'Discord refused the request (HTTP 403).'],
    ])('a message refused %i %o is said in our words', async (status, body, words) => {
        h.status = status;
        h.body = typeof body === 'string' ? body : JSON.stringify(body);
        expect(JSON.parse(await said(() => d.sendDiscordChannelMessage(CHANNEL, { content: 'x' }, ORG)))).toEqual({ error: words });
    });

    it('an event refused for its fields names the fields, ours, and no other key Discord sent', async () => {
        const refused = async (errors: unknown) => { h.body = refusal({ errors }); return JSON.parse(await said(() => d.createGuildScheduledEvent(event))) as { error: string }; };
        const e = { _errors: [{ message: WORDS }] };
        expect(await refused({ name: e })).toEqual({ error: 'Discord refused the event. Check the name.' });
        expect(await refused({ scheduled_start_time: e, name: e, entity_metadata: { location: e } })).toEqual({ error: 'Discord refused the event. Check the name, the start time and the location.' });
        for (const errors of [{ [WORDS]: e }, {}, null, 'x', []]) {
            expect(await refused(errors)).toEqual({ error: 'Discord could not take what was sent. Check what was entered (its length, its time and its links) and try again.' });
        }
    });

    it("the sign-in keeps Discord's machine word and nothing freer", async () => {
        h.body = refusal({ error: 'invalid_client' });
        expect(await said(() => d.exchangeCodeForToken('code', 'https://org.myrsi.org/', ORG))).toBe('threw Discord OAuth failed: invalid_client');
        // An org's invalid_client is held for a few minutes (tests/discordRestGuard.test.ts): each refusal below is Discord's.
        d._resetOAuthClientHolds();
        for (const error of ['Not A Word', 'x'.repeat(41), 7, null]) {
            h.body = refusal({ error });
            expect(await said(() => d.exchangeCodeForToken('code', 'https://org.myrsi.org/', ORG))).toBe('threw Discord OAuth failed: unknown');
        }
    });

    it('a member not in the server is still null, and the log names nobody', async () => {
        h.status = 404;
        expect(await said(() => d.getDiscordMember(USER, ORG))).toBe('null');
        expect(h.lines).toEqual([{ level: 'info', msg: "a member is not in the org's Discord server", fields: { organizationId: ORG } }]);
    });
});

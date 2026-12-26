// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeVoiceDb } from './fixtures/commsVoiceDb';

// =============================================================================
// All stations on a net bound to a Discord channel is also posted in that channel, mentioning nobody. The real callNet on the voice
// fixture; Discord at the fetch. Only while the bot is on; never fails the call; a standing or unit net only.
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
vi.mock('../lib/livekitRooms.js', async () => (await import('./fixtures/fakeLiveKitRooms')).fakeRooms);
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, auditLog: vi.fn() }));
vi.mock('../lib/secrets.js', async () => (await import('./helpers/secretsMock')).withOrgSecrets({
    getOrgSecret: async (_org: string, key: string) => (key === 'DISCORD_BOT_TOKEN' ? 'BOT-TOKEN-SECRET' : key === 'DISCORD_GUILD_ID' ? '900000000000000001' : null),
    readBotSecrets: async () => ({ botToken: 'BOT-TOKEN-SECRET', guildId: '900000000000000001' }),
}));
vi.mock('../lib/pushTransport.js', () => ({ deliverPush: async () => undefined, loadRecipientProfiles: async () => new Map() }));

const { makeFakeDiscord, route } = await import('./helpers/fakeDiscordRest');
const discord = makeFakeDiscord();
vi.stubGlobal('fetch', discord.fetch);

const { callNet } = await import('../lib/radio');
const { commsCallLimiter } = await import('../lib/authRateLimit');
const { cache } = await import('../lib/cache');
const { lk } = await import('./fixtures/fakeLiveKitRooms');
const W = await import('./fixtures/commsVoiceWorld');
const { ORG, M, seedWorld, seedLease } = W;

const GUILD = '900000000000000001';
const DISPATCH_CH = '700000000000000011';
const UNIT_CH = '700000000000000012';
const posts = () => discord.sent().filter((r) => r.method === 'POST' && /^\/channels\/\d+\/messages$/.test(r.path));
const net = (id: string) => h.db.tables.comms_nets.find((n) => n.id === id)!;

beforeEach(() => {
    seedWorld(h.db);
    cache.clear();
    lk.reset();
    commsCallLimiter._reset?.();
    discord.clear();
    discord.on(route('POST', /^\/channels\/\d+\/messages$/, () => ({ status: 200, json: { id: '600000000000000001' } })));
    net('c0c0c0c0-0000-4000-8000-000000000001').discord_channel_id = DISPATCH_CH;
    net('c0c0c0c0-0000-4000-8000-000000000003').discord_channel_id = UNIT_CH;
    h.db.tables.comms_discord_links = [{
        organization_id: ORG, enabled: true, state: 'live', last_heartbeat_at: new Date().toISOString(),
        guild_id: GUILD, keep_op_channels: false, application_id: '800000000000000001', updated_at: new Date().toISOString(),
    }];
    seedLease(h.db, M.onDuty, ORG, { talk: 'radio-dispatch' });
});

describe('a bound net\'s call goes to its Discord channel too', () => {
    it('the answer names the channel for the sender\'s line ("and posted in #hangar-bay"), from the bot\'s guild read; unread, no name', async () => {
        discord.on(
            route('POST', /^\/channels\/\d+\/messages$/, () => ({ status: 200, json: { id: '600000000000000001' } })),
            route('GET', /^\/guilds\/\d+\/channels$/, () => ({ status: 200, json: [{ id: DISPATCH_CH, name: 'hangar-bay', type: 2, parent_id: null, position: 0 }] })),
        );
        const sent = await callNet(ORG, M.dispatcher, 'radio-dispatch', 'Regroup.');
        expect(sent).toMatchObject({ discordChannelId: DISPATCH_CH, discordChannelName: 'hangar-bay' });
        cache.clear();
        commsCallLimiter._reset?.();
        discord.clear();
        discord.on(
            route('POST', /^\/channels\/\d+\/messages$/, () => ({ status: 200, json: { id: '600000000000000002' } })),
            route('GET', /^\/guilds\/\d+\/channels$/, () => ({ status: 500, json: {} })),
        );
        const again = await callNet(ORG, M.dispatcher, 'radio-dispatch', 'Regroup again.');
        expect(again).toMatchObject({ discordChannelId: DISPATCH_CH, discordChannelName: null });
    });

    it('posted in the channel, its words escaped, mentioning nobody; the answer names the channel', async () => {
        const sent = await callNet(ORG, M.dispatcher, 'radio-dispatch', '@everyone *regroup* at <@123> now');
        expect(sent.reached).toBe(1);
        expect(sent.discordChannelId).toBe(DISPATCH_CH);
        expect(posts()).toEqual([expect.objectContaining({
            path: `/channels/${DISPATCH_CH}/messages`,
            body: { content: 'All stations: @everyone \\*regroup\\* at \\<@123\\> now', allowed_mentions: { parse: [] } },
        })]);
    });

    it('a unit\'s net, by its lead: posted in the unit net\'s channel', async () => {
        const sent = await callNet(ORG, M.lead, 'radio-unit-10', 'Check in.');
        expect(sent.discordChannelId).toBe(UNIT_CH);
        expect(posts().map((p) => p.path)).toEqual([`/channels/${UNIT_CH}/messages`]);
    });
});

describe('what posts nothing, and never fails the call', () => {
    it('the bot off: nothing posted, the call stands', async () => {
        h.db.tables.comms_discord_links[0].enabled = false;
        const sent = await callNet(ORG, M.dispatcher, 'radio-dispatch', 'Check in.');
        expect(sent.discordChannelId).toBeNull();
        expect(sent.reached).toBe(1);
        expect(posts()).toEqual([]);
    });

    it('a net with no channel: nothing posted', async () => {
        const sent = await callNet(ORG, M.dispatcher, 'radio-ops', 'Check in.');
        expect(sent.discordChannelId).toBeNull();
        expect(posts()).toEqual([]);
    });

    it('Discord failing: the call stands, the answer says it was not posted', async () => {
        discord.on(route('POST', /messages/, () => ({ status: 500, json: { message: 'internal <<DISCORD-TEXT>>' } })));
        const sent = await callNet(ORG, M.dispatcher, 'radio-dispatch', 'Check in.');
        expect(sent.discordChannelId).toBeNull();
        expect(h.db.tables.comms_net_calls).toHaveLength(1);
    });

    it('our own read of the link failing: the call stands', async () => {
        h.db.failNext.push({ table: 'comms_discord_links', verb: 'select' });
        const sent = await callNet(ORG, M.dispatcher, 'radio-dispatch', 'Check in.');
        expect(sent.discordChannelId).toBeNull();
        expect(posts()).toEqual([]);
    });
});

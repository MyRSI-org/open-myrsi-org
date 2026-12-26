// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeVoiceDb } from './fixtures/commsVoiceDb';

// =============================================================================
// comms:update_net / comms:create_net are still the only writers of a net's Discord channel. The real lib/db/comms.ts and
// lib/commsBot/bindings.ts on the voice fixture; the guild's channel list and the note at Discord's fetch. One channel to a net
// (in words), another guild's channel refused, a failed Discord read refused in words (never a guess), the picker never an empty
// list for "could not tell", and the note posted on bind, edited on rename, deleted on unbind and on delete.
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
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, auditLog: vi.fn() }));
vi.mock('../lib/secrets.js', async () => (await import('./helpers/secretsMock')).withOrgSecrets({
    getOrgSecret: async (_org: string, key: string) => (key === 'DISCORD_BOT_TOKEN' ? 'BOT-TOKEN-SECRET' : key === 'DISCORD_GUILD_ID' ? '900000000000000001' : null),
    readBotSecrets: async () => ({ botToken: 'BOT-TOKEN-SECRET', guildId: '900000000000000001' }),
}));

const { makeFakeDiscord, route } = await import('./helpers/fakeDiscordRest');
const discord = makeFakeDiscord();
vi.stubGlobal('fetch', discord.fetch);

const { updateNet, deleteStandingNet, createStandingNet } = await import('../lib/db/comms');
const { BINDING_WORDS, listBindableChannels } = await import('../lib/commsBot/bindings');
const { cache } = await import('../lib/cache');
const { SecurityDenial } = await import('../lib/errors');
const W = await import('./fixtures/commsVoiceWorld');
const { ORG, M, seedWorld, overlay } = W;

const GUILD = '900000000000000001';
const VOICE_A = '700000000000000001';
const VOICE_B = '700000000000000002';
const TEXT_C = '700000000000000003';
const FOREIGN = '799999999999999999';
const HANGAR = 'd0d0d0d0-0000-4000-8000-000000000001';
const RESCUE = 'd0d0d0d0-0000-4000-8000-000000000002';
const NOTE = '600000000000000001';
const NOTE_2 = '600000000000000002';

const GUILD_CHANNELS = [
    { id: VOICE_A, name: 'hangar', type: 2, position: 1, parent_id: null },
    { id: VOICE_B, name: 'rescue', type: 2, position: 2, parent_id: null },
    { id: TEXT_C, name: 'ops-chat', type: 0, position: 3, parent_id: null },
    { id: '700000000000000099', name: 'Ops', type: 4, position: 0 },
];

// The guild's roles, read beside the list to judge which channels the org's members can see. @everyone may View Channel.
const VIEW = 1n << 10n;
let guildRoles: Array<{ id: string; permissions: string }> = [];
const rolesRoute = () => route('GET', /^\/guilds\/\d+\/roles$/, () => ({ status: 200, json: guildRoles }));

const row = (id: string) => h.db.tables.comms_nets.find((n) => n.id === id)!;
const sent = (method: string) => discord.sent().filter((r) => r.method === method && r.path.startsWith('/channels/'));
let posted = 0;

function guildAnswers(channels: { status: number; json?: unknown } = { status: 200, json: GUILD_CHANNELS }): void {
    discord.on(
        route('GET', /^\/guilds\/\d+\/channels$/, () => channels),
        route('GET', /^\/guilds\/\d+$/, () => ({ status: 200, json: { name: 'Test Guild' } })),
        rolesRoute(),
        route('POST', /^\/channels\/\d+\/messages$/, () => ({ status: 200, json: { id: posted++ === 0 ? NOTE : NOTE_2 } })),
        route('PATCH', /^\/channels\/\d+\/messages\/\d+$/, () => ({ status: 200, json: {} })),
        route('DELETE', /^\/channels\/\d+\/messages\/\d+$/, () => ({ status: 204 })),
    );
}

beforeEach(() => {
    seedWorld(h.db);
    cache.clear();
    discord.clear();
    posted = 0;
    guildRoles = [{ id: GUILD, permissions: String(VIEW) }];
    guildAnswers();
    h.db.tables.comms_nets.push(
        overlay({ id: HANGAR, organization_id: ORG, scope: 'standing', carrier: 'discord_voice', name: 'Hangar Bay', sort_order: 40 }),
        overlay({ id: RESCUE, organization_id: ORG, scope: 'standing', carrier: 'discord_voice', name: 'Rescue Voice', discord_channel_id: VOICE_B, sort_order: 50 }),
    );
    h.db.tables.comms_discord_links = [{
        organization_id: ORG, enabled: true, state: 'live', last_heartbeat_at: new Date().toISOString(),
        guild_id: GUILD, keep_op_channels: false, application_id: '800000000000000001', updated_at: new Date().toISOString(),
    }];
});

describe('a channel the net may carry', () => {
    it('a LiveKit net takes a voice channel only: a text channel is refused in words, nothing written', async () => {
        const e = await updateNet(ORG, M.dispatcher, 'channel:dispatch', { discordChannelId: TEXT_C }).catch((x) => x);
        expect(e).not.toBeInstanceOf(SecurityDenial);
        expect(e.message).toBe(BINDING_WORDS.voiceChannel);
        expect(h.db.tables.comms_nets.filter((n) => n.discord_channel_id === TEXT_C)).toEqual([]);
        await updateNet(ORG, M.dispatcher, 'channel:dispatch', { discordChannelId: VOICE_A });
        expect(h.db.tables.comms_nets.filter((n) => n.discord_channel_id === VOICE_A)).toHaveLength(1);
    });

    it('a channel made since the guild list was cached binds: the miss reads the guild afresh, no denial', async () => {
        const NEW = '700000000000000004';
        await listBindableChannels(ORG);
        discord.clear();
        guildAnswers({ status: 200, json: [...GUILD_CHANNELS, { id: NEW, name: 'new-voice', type: 2, position: 5, parent_id: null }] });
        await updateNet(ORG, M.dispatcher, `net:${HANGAR}`, { discordChannelId: NEW });
        expect(row(HANGAR).discord_channel_id).toBe(NEW);
        expect(discord.sent().filter((r) => r.method === 'GET' && /^\/guilds\/\d+\/channels$/.test(r.path))).toHaveLength(1);
    });

    it('a channel made just after another forced read (the console\'s check) still binds: no false cross-org denial', async () => {
        const NEW = '700000000000000005';
        const { listGuildChannels } = await import('../lib/discord');
        // The admin console's connection check forces a read; the owner then makes a channel and binds it within 10 s.
        await listGuildChannels(ORG, { forceRefresh: true });
        discord.clear();
        guildAnswers({ status: 200, json: [...GUILD_CHANNELS, { id: NEW, name: 'new-voice', type: 2, position: 5, parent_id: null }] });
        const e = await updateNet(ORG, M.dispatcher, `net:${HANGAR}`, { discordChannelId: NEW }).catch((x) => x);
        expect(e).not.toBeInstanceOf(SecurityDenial);
        expect(row(HANGAR).discord_channel_id).toBe(NEW);
        expect(discord.sent().filter((r) => r.method === 'GET' && /^\/guilds\/\d+\/channels$/.test(r.path))).toHaveLength(1);
    });

    it('binds a voice channel of this guild, and posts the note there, mentioning nobody', async () => {
        await updateNet(ORG, M.dispatcher, `net:${HANGAR}`, { discordChannelId: VOICE_A });
        expect(row(HANGAR)).toMatchObject({ discord_channel_id: VOICE_A, discord_note_message_id: NOTE });
        const [note] = sent('POST');
        expect(note.path).toBe(`/channels/${VOICE_A}/messages`);
        expect(note.body).toMatchObject({ allowed_mentions: { parse: [] } });
        expect(String((note.body as { content: string }).content)).toContain('Hangar Bay');
    });

    it('a channel another net carries: refused in words naming that net, nothing written, nothing posted', async () => {
        const e = await updateNet(ORG, M.dispatcher, `net:${HANGAR}`, { discordChannelId: VOICE_B }).catch((x) => x);
        expect(e.message).toBe(BINDING_WORDS.taken('Rescue Voice'));
        expect(row(HANGAR).discord_channel_id).toBeNull();
        expect(sent('POST')).toEqual([]);
    });

    it('the same rule holds for a LiveKit net\'s channel, and when a net is made', async () => {
        const e = await updateNet(ORG, M.dispatcher, 'channel:dispatch', { discordChannelId: VOICE_B }).catch((x) => x);
        expect(e.message).toBe(BINDING_WORDS.taken('Rescue Voice'));
        const e2 = await createStandingNet(ORG, M.dispatcher, { name: 'Overflow', carrier: 'discord_voice', discordChannelId: VOICE_B }).catch((x) => x);
        expect(e2.message).toBe(BINDING_WORDS.taken('Rescue Voice'));
        expect(h.db.tables.comms_nets.filter((n) => n.name === 'Overflow')).toEqual([]);
    });

    it('unknown ids saved again and again read the guild afresh once a window, then say try again (sweep-comms verify LOW 5)', async () => {
        await listBindableChannels(ORG);
        discord.clear();
        const first = await updateNet(ORG, M.dispatcher, `net:${HANGAR}`, { discordChannelId: FOREIGN }).catch((x) => x);
        expect(first).toBeInstanceOf(SecurityDenial);
        for (let i = 0; i < 3; i++) {
            const again = await updateNet(ORG, M.dispatcher, `net:${HANGAR}`, { discordChannelId: FOREIGN }).catch((x) => x);
            expect(again).not.toBeInstanceOf(SecurityDenial);
            expect(again.message).toBe(BINDING_WORDS.unread);
        }
        expect(discord.sent().filter((r) => r.method === 'GET' && /^\/guilds\/\d+\/channels$/.test(r.path))).toHaveLength(1);
        expect(row(HANGAR).discord_channel_id).toBeNull();
    });

    it('another guild\'s channel: refused (a SecurityDenial), nothing written', async () => {
        const e = await updateNet(ORG, M.dispatcher, `net:${HANGAR}`, { discordChannelId: FOREIGN }).catch((x) => x);
        expect(e).toBeInstanceOf(SecurityDenial);
        expect(e.message).toBe(BINDING_WORDS.notOurs);
        expect(row(HANGAR).discord_channel_id).toBeNull();
    });

    it('a text channel on a Discord voice net: refused in words', async () => {
        const e = await updateNet(ORG, M.dispatcher, `net:${HANGAR}`, { discordChannelId: TEXT_C }).catch((x) => x);
        expect(e.message).toBe(BINDING_WORDS.voiceOnly);
    });

    it('Discord\'s channel list failing: refused in words, never bound on a guess', async () => {
        guildAnswers({ status: 503, json: { message: 'upstream <<DISCORD-TEXT>>' } });
        const e = await updateNet(ORG, M.dispatcher, `net:${HANGAR}`, { discordChannelId: VOICE_A }).catch((x) => x);
        expect(e.message).toBe(BINDING_WORDS.unread);
        expect(row(HANGAR).discord_channel_id).toBeNull();
    });
});

describe('the note follows the binding', () => {
    beforeEach(async () => {
        await updateNet(ORG, M.dispatcher, `net:${HANGAR}`, { discordChannelId: VOICE_A });
        discord.clear();
    });

    it('renamed: the note is edited in place', async () => {
        await updateNet(ORG, M.dispatcher, `net:${HANGAR}`, { name: 'Flight Deck' });
        const [edit] = sent('PATCH');
        expect(edit.path).toBe(`/channels/${VOICE_A}/messages/${NOTE}`);
        expect(String((edit.body as { content: string }).content)).toContain('Flight Deck');
        expect(sent('POST')).toEqual([]);
    });

    it('unbound: the note is deleted and forgotten', async () => {
        await updateNet(ORG, M.dispatcher, `net:${HANGAR}`, { discordChannelId: null });
        expect(sent('DELETE').map((r) => r.path)).toEqual([`/channels/${VOICE_A}/messages/${NOTE}`]);
        expect(row(HANGAR)).toMatchObject({ discord_channel_id: null, discord_note_message_id: null });
    });

    it('moved to another channel: the old note goes and a new one is posted there', async () => {
        h.db.tables.comms_nets.find((n) => n.id === RESCUE)!.discord_channel_id = null;
        await updateNet(ORG, M.dispatcher, `net:${HANGAR}`, { discordChannelId: VOICE_B });
        expect(sent('DELETE').map((r) => r.path)).toEqual([`/channels/${VOICE_A}/messages/${NOTE}`]);
        expect(sent('POST').map((r) => r.path)).toEqual([`/channels/${VOICE_B}/messages`]);
        expect(row(HANGAR).discord_note_message_id).toBe(NOTE_2);
    });

    it('the net deleted: its note goes with it', async () => {
        await deleteStandingNet(ORG, `net:${HANGAR}`);
        expect(sent('DELETE').map((r) => r.path)).toEqual([`/channels/${VOICE_A}/messages/${NOTE}`]);
    });
});

describe('the bot off, and the picker', () => {
    it('the bot off: the channel is bound, no note is posted', async () => {
        h.db.tables.comms_discord_links[0].enabled = false;
        // The picker says the bot is off, so the form says a join link only.
        const read = await listBindableChannels(ORG);
        expect(read.ok && read.botOn).toBe(false);
        await updateNet(ORG, M.dispatcher, `net:${HANGAR}`, { discordChannelId: VOICE_A });
        expect(row(HANGAR).discord_channel_id).toBe(VOICE_A);
        expect(sent('POST')).toEqual([]);
    });

    it('the picker: the guild\'s voice and text channels, a carried one marked with its net', async () => {
        const read = await listBindableChannels(ORG);
        expect(read.ok).toBe(true);
        if (!read.ok) return;
        // The form's words follow the bot (a join link only while it is off).
        expect(read.botOn).toBe(true);
        expect(read.channels.map((c) => [c.id, c.kind, c.taken, c.carriedBy])).toEqual([
            [VOICE_A, 'voice', false, null],
            [VOICE_B, 'voice', true, `net:${RESCUE}`],
            [TEXT_C, 'text', false, null],
        ]);
    });

    it('the picker when Discord cannot be read: says so, never an empty list', async () => {
        guildAnswers({ status: 503, json: {} });
        expect(await listBindableChannels(ORG)).toEqual({ ok: false, reason: 'unread', words: BINDING_WORDS.unread });
    });
});

// =============================================================================
// Discord's own visibility. A channel only some can see in Discord (an officers' room) is never offered by name and carries no
// net; open means @everyone, or @everyone with a Discord role the role map gives the Member role, may View Channel there.
// =============================================================================

describe('a channel the org\'s members cannot see in Discord', () => {
    const OFFICERS = '700000000000000010';
    const MEMBERS_ONLY = '700000000000000011';
    const HIDDEN_CAT = '700000000000000012';
    const UNDER_HIDDEN = '700000000000000013';
    const MEMBER_ROLE = '500000000000000020';
    const OFFICER_ROLE = '500000000000000021';
    const deny = (id: string, type = 0) => ({ id, type, allow: '0', deny: String(VIEW) });
    const allow = (id: string, type = 0) => ({ id, type, allow: String(VIEW), deny: '0' });
    const CHANNELS = [
        ...GUILD_CHANNELS,
        // @everyone denied, the officers' Discord role let in.
        { id: OFFICERS, name: 'officers-voice', type: 2, position: 6, parent_id: null, permission_overwrites: [deny(GUILD), allow(OFFICER_ROLE)] },
        // @everyone denied, the Discord role mapped to the Member role let in.
        { id: MEMBERS_ONLY, name: 'members-voice', type: 2, position: 7, parent_id: null, permission_overwrites: [deny(GUILD), allow(MEMBER_ROLE)] },
        { id: HIDDEN_CAT, name: 'Command Staff', type: 4, position: 8, permission_overwrites: [deny(GUILD)] },
        { id: UNDER_HIDDEN, name: 'staff-room', type: 2, position: 9, parent_id: HIDDEN_CAT, permission_overwrites: [deny(GUILD), allow(OFFICER_ROLE)] },
    ];
    beforeEach(() => {
        guildRoles = [{ id: GUILD, permissions: String(VIEW) }, { id: MEMBER_ROLE, permissions: '0' }, { id: OFFICER_ROLE, permissions: '0' }];
        h.db.tables.rank_mappings = [
            { organization_id: ORG, discord_role_id: MEMBER_ROLE, role_id: W.R.member, rank_id: null },
            { organization_id: ORG, discord_role_id: OFFICER_ROLE, role_id: W.R.admin, rank_id: null },
        ];
        guildAnswers({ status: 200, json: CHANNELS });
    });

    it('the picker offers only what members can see: no hidden channel or category name reaches it', async () => {
        const read = await listBindableChannels(ORG);
        expect(read.ok).toBe(true);
        if (!read.ok) return;
        expect(read.channels.map((c) => c.id)).toEqual([VOICE_A, VOICE_B, TEXT_C, MEMBERS_ONLY]);
        expect(JSON.stringify(read)).not.toMatch(/officers-voice|staff-room|Command Staff/);
        expect(read.categories.map((c) => c.id)).toEqual(['700000000000000099']);
    });

    it('binding a hidden channel is refused in words, nothing written, nothing posted; one members can see binds', async () => {
        for (const id of [OFFICERS, UNDER_HIDDEN]) {
            const e = await updateNet(ORG, M.dispatcher, `net:${HANGAR}`, { discordChannelId: id }).catch((x) => x);
            expect(e.message).toBe(BINDING_WORDS.hidden);
            expect(row(HANGAR).discord_channel_id).toBeNull();
        }
        expect(sent('POST')).toEqual([]);
        await updateNet(ORG, M.dispatcher, `net:${HANGAR}`, { discordChannelId: MEMBERS_ONLY });
        expect(row(HANGAR).discord_channel_id).toBe(MEMBERS_ONLY);
    });

    it('a guild where @everyone sees nothing: the Member role\'s Discord role decides; with no such role, nothing is open', async () => {
        guildRoles = [{ id: GUILD, permissions: '0' }, { id: MEMBER_ROLE, permissions: String(VIEW) }, { id: OFFICER_ROLE, permissions: '0' }];
        const read = await listBindableChannels(ORG);
        expect(read.ok && read.channels.map((c) => c.id)).toEqual([VOICE_A, VOICE_B, TEXT_C, MEMBERS_ONLY]);
        h.db.tables.rank_mappings = [];
        cache.clear();
        const none = await listBindableChannels(ORG);
        expect(none.ok && none.channels).toEqual([]);
        const e = await updateNet(ORG, M.dispatcher, `net:${HANGAR}`, { discordChannelId: VOICE_A }).catch((x) => x);
        expect(e.message).toBe(BINDING_WORDS.hidden);
    });

    it('the roles that could not be read: the picker says so and a bind is refused in words, never a guess', async () => {
        discord.on(
            route('GET', /^\/guilds\/\d+\/channels$/, () => ({ status: 200, json: CHANNELS })),
            route('GET', /^\/guilds\/\d+$/, () => ({ status: 200, json: { name: 'Test Guild' } })),
            route('GET', /^\/guilds\/\d+\/roles$/, () => ({ status: 503, json: {} })),
        );
        expect(await listBindableChannels(ORG)).toEqual({ ok: false, reason: 'unread', words: BINDING_WORDS.unread });
        const e = await updateNet(ORG, M.dispatcher, `net:${HANGAR}`, { discordChannelId: VOICE_A }).catch((x) => x);
        expect(e.message).toBe(BINDING_WORDS.unread);
        expect(row(HANGAR).discord_channel_id).toBeNull();
    });

    it('an overwrite that would not parse: that channel counts as hidden', async () => {
        guildAnswers({ status: 200, json: [...GUILD_CHANNELS.slice(0, 1), { ...GUILD_CHANNELS[1], permission_overwrites: [{ id: GUILD, type: 0, allow: 'x', deny: '0' }] }] });
        const read = await listBindableChannels(ORG);
        expect(read.ok && read.channels.map((c) => c.id)).toEqual([VOICE_A]);
    });
});

// =============================================================================
// A Discord TEXT net's channel topic, and "Who may hear it".
// =============================================================================

const OPS_CHAT = 'd0d0d0d0-0000-4000-8000-000000000003';
const TEXT_D = '700000000000000005';
const { readNetDiscordRoles } = await import('../lib/db/comms');
const { bindingTopicText } = await import('../lib/commsBot/words');
const { syncBindingTopic } = await import('../lib/commsBot/bindings');

/** The guild, plus the channels' own GET (its topic now) and PATCH (a topic written). */
function topicAnswers(topicNow: (channelId: string) => string | null = () => null, patch: { status: number; json?: unknown } = { status: 200, json: {} }): void {
    discord.on(
        route('GET', /^\/guilds\/\d+\/channels$/, () => ({ status: 200, json: [...GUILD_CHANNELS, { id: TEXT_D, name: 'logistics', type: 0, position: 4, parent_id: null }] })),
        route('GET', /^\/guilds\/\d+$/, () => ({ status: 200, json: { name: 'Test Guild' } })),
        rolesRoute(),
        route('GET', /^\/channels\/\d+$/, (req) => ({ status: 200, json: { id: req.path.split('/')[2], topic: topicNow(req.path.split('/')[2]) } })),
        route('PATCH', /^\/channels\/\d+$/, () => patch),
    );
}
const topicWrites = () => discord.sent().filter((r) => r.method === 'PATCH' && /^\/channels\/\d+$/.test(r.path)).map((r) => ({ channel: r.path.split('/')[2], body: r.body }));

describe('a Discord text net\'s channel topic (1g "The channel describes itself")', () => {
    beforeEach(() => {
        h.db.tables.comms_nets.push(overlay({ id: OPS_CHAT, organization_id: ORG, scope: 'standing', carrier: 'discord_text', name: 'Ops Chat', sort_order: 60 }));
        topicAnswers();
    });

    it('bound: the topic names the net, nothing else; renamed: written again; the same name and channel saved again: nothing sent', async () => {
        await updateNet(ORG, M.dispatcher, `net:${OPS_CHAT}`, { discordChannelId: TEXT_C });
        expect(topicWrites()).toEqual([{ channel: TEXT_C, body: { topic: 'This channel is the MyRSI net Ops Chat.' } }]);
        discord.clear();
        await updateNet(ORG, M.dispatcher, `net:${OPS_CHAT}`, { name: 'Ops *Chat*' });
        expect(topicWrites()).toEqual([{ channel: TEXT_C, body: { topic: bindingTopicText('Ops *Chat*') } }]);
        expect(bindingTopicText('Ops *Chat*')).toBe('This channel is the MyRSI net Ops \\*Chat\\*.');
        discord.clear();
        await updateNet(ORG, M.dispatcher, `net:${OPS_CHAT}`, { name: 'Ops *Chat*', discordChannelId: TEXT_C });
        expect(topicWrites()).toEqual([]);
    });

    it('a text net made bound gets its topic; a voice net never gets one', async () => {
        const made = await createStandingNet(ORG, M.dispatcher, { name: 'Logistics', carrier: 'discord_text', discordChannelId: TEXT_D });
        expect(made.key.startsWith('net:')).toBe(true);
        expect(topicWrites()).toEqual([{ channel: TEXT_D, body: { topic: 'This channel is the MyRSI net Logistics.' } }]);
        discord.clear();
        topicAnswers();
        await updateNet(ORG, M.dispatcher, `net:${HANGAR}`, { discordChannelId: VOICE_A });
        expect(topicWrites()).toEqual([]);
        // Asked of a bound voice net directly, the topic sync still writes nothing (a voice channel has no topic).
        await syncBindingTopic(ORG, HANGAR, null);
        expect(topicWrites()).toEqual([]);
    });

    it('the bot off: bound, no topic written; Discord refusing the topic: the net is still saved and nothing throws', async () => {
        h.db.tables.comms_discord_links[0].enabled = false;
        await updateNet(ORG, M.dispatcher, `net:${OPS_CHAT}`, { discordChannelId: TEXT_C });
        expect(row(OPS_CHAT).discord_channel_id).toBe(TEXT_C);
        expect(topicWrites()).toEqual([]);
        h.db.tables.comms_discord_links[0].enabled = true;
        topicAnswers(() => null, { status: 403, json: { code: 50013 } });
        await expect(updateNet(ORG, M.dispatcher, `net:${OPS_CHAT}`, { name: 'Ops Net' })).resolves.toEqual({ key: `net:${OPS_CHAT}` });
        expect(row(OPS_CHAT).name).toBe('Ops Net');
        expect(topicWrites()).toHaveLength(1);
    });

    it('moved or unbound: the old channel\'s topic is taken back only while it still reads as ours', async () => {
        row(OPS_CHAT).discord_channel_id = TEXT_C;
        topicAnswers((id) => (id === TEXT_C ? bindingTopicText('Ops Chat') : null));
        await updateNet(ORG, M.dispatcher, `net:${OPS_CHAT}`, { discordChannelId: TEXT_D });
        expect(topicWrites()).toEqual([
            { channel: TEXT_C, body: { topic: '' } },
            { channel: TEXT_D, body: { topic: 'This channel is the MyRSI net Ops Chat.' } },
        ]);
        discord.clear();
        // Somebody wrote their own topic in Discord since: unbinding leaves it.
        topicAnswers(() => 'Our logistics chat. Be nice.');
        await updateNet(ORG, M.dispatcher, `net:${OPS_CHAT}`, { discordChannelId: null });
        expect(row(OPS_CHAT).discord_channel_id).toBeNull();
        expect(topicWrites()).toEqual([]);
    });

    it('the text net deleted: its topic goes with it while it is ours', async () => {
        row(OPS_CHAT).discord_channel_id = TEXT_C;
        topicAnswers(() => bindingTopicText('Ops Chat'));
        await deleteStandingNet(ORG, `net:${OPS_CHAT}`);
        expect(topicWrites()).toEqual([{ channel: TEXT_C, body: { topic: '' } }]);
    });
});

describe('Who may hear it (1g): the Discord roles the role map grants the net\'s hear list', () => {
    const DISPATCH_ROLE = '500000000000000001';
    const GONE_ROLE = '500000000000000002';
    const LEAKED = '500000000000000009';
    beforeEach(() => {
        row(HANGAR).discord_channel_id = VOICE_A;
        h.db.tables.comms_net_access = [
            { id: 1, organization_id: ORG, net_id: HANGAR, mode: 'hear', preset: 'role', role_id: 103, unit_id: null, permission: null },
            { id: 2, organization_id: ORG, net_id: HANGAR, mode: 'hear', preset: 'on_duty', role_id: null, unit_id: null, permission: null },
            { id: 3, organization_id: ORG, net_id: HANGAR, mode: 'hear', preset: 'role', role_id: 150, unit_id: null, permission: null },
            // A speak rule is not who hears it.
            { id: 4, organization_id: ORG, net_id: HANGAR, mode: 'speak', preset: 'role', role_id: 104, unit_id: null, permission: null },
        ];
        h.db.tables.rank_mappings = [
            { organization_id: ORG, discord_role_id: DISPATCH_ROLE, role_id: 103, rank_id: null },
            { organization_id: ORG, discord_role_id: GONE_ROLE, role_id: 103, rank_id: null },
            { organization_id: ORG, discord_role_id: '500000000000000003', role_id: 104, rank_id: null },
            // Another org's map for the same role id grants nothing here.
            { organization_id: W.OTHER, discord_role_id: LEAKED, role_id: 150, rank_id: null },
        ];
        h.db.tables.synced_discord_roles = [
            { organization_id: ORG, id: DISPATCH_ROLE, name: 'Dispatch', color: '#3366ff' },
            { organization_id: ORG, id: '500000000000000003', name: 'Admins', color: '#000000' },
            { organization_id: W.OTHER, id: GONE_ROLE, name: 'Leaked name', color: '#ff0000' },
            { organization_id: W.OTHER, id: LEAKED, name: 'Leaked map', color: '#ff0000' },
        ];
    });

    it('each role on the saved hear list, in order, with its mapped Discord roles: synced by this org\'s role list, names only', async () => {
        const read = await readNetDiscordRoles(ORG, `net:${HANGAR}`);
        expect(read).toEqual({
            roles: [
                { roleId: 103, discord: [{ name: 'Dispatch', color: '#3366ff', synced: true }, { name: null, color: null, synced: false }] },
                { roleId: 150, discord: [] },
            ],
        });
        // No Discord id leaves the server, and no other org's row reaches the answer.
        const wire = JSON.stringify(read);
        for (const id of [DISPATCH_ROLE, GONE_ROLE, LEAKED]) expect(wire).not.toContain(id);
        expect(wire).not.toContain('Leaked');
    });

    it('a net with no named role to hear it answers none; another org\'s net is refused; a failed role-map read throws, never none', async () => {
        h.db.tables.comms_net_access = h.db.tables.comms_net_access.filter((r) => r.preset !== 'role');
        expect(await readNetDiscordRoles(ORG, `net:${HANGAR}`)).toEqual({ roles: [] });
        await expect(readNetDiscordRoles(W.OTHER, `net:${HANGAR}`)).rejects.toBeInstanceOf(SecurityDenial);
        h.db.tables.comms_net_access.push({ id: 5, organization_id: ORG, net_id: HANGAR, mode: 'hear', preset: 'role', role_id: 103, unit_id: null, permission: null });
        h.db.failNext.push({ table: 'rank_mappings', verb: 'select' });
        await expect(readNetDiscordRoles(ORG, `net:${HANGAR}`)).rejects.toThrow('Failed to read the Discord role map');
        h.db.failNext.push({ table: 'synced_discord_roles', verb: 'select' });
        await expect(readNetDiscordRoles(ORG, `net:${HANGAR}`)).rejects.toThrow('Failed to read the synced Discord roles');
    });
});

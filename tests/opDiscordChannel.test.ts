// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeVoiceDb } from './fixtures/commsVoiceDb';

// =============================================================================
// An operation's own Discord voice channel. The real lib/commsBot/opChannels.ts on the voice fixture; Discord at the fetch, where a
// classified operation's name is looked for and never found. No category, no write; the bot off, no write; a failure is words and never
// a throw (the publish is never blocked); remove only ours, only on the count shown; keep hides the offer; the embed and the scheduled
// event point at the channel.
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

const { makeOpChannel, opChannelMakeable, readOpChannel, removeOpChannel, opChannelName, dropOpChannelBeforeRun, dropOpChannelForPin, renameOpChannel, opChannelIdForEmbed, OP_CHANNEL_WORDS, OP_CHANNEL_PLAN_ID } = await import('../lib/commsBot/opChannels');
const { buildOperationAnnouncementEmbed, createGuildScheduledEvent } = await import('../lib/discord');
const { cache } = await import('../lib/cache');
const W = await import('./fixtures/commsVoiceWorld');
const { ORG, M, OP_LIVE, OP_SECRET, OP_DONE, seedWorld, overlay } = W;

const GUILD = '900000000000000001';
const CAT = '700000000000000099';
const NEW_CH = '700000000000000050';
const DONE_CH = '700000000000000051';
const DONE_NET = 'd0d0d0d0-0000-4000-8000-000000000051';

const creates = () => discord.sent().filter((r) => r.method === 'POST' && r.path === `/guilds/${GUILD}/channels`);
const deletes = () => discord.sent().filter((r) => r.method === 'DELETE' && r.path.startsWith('/channels/'));
const opNets = (opId: string) => h.db.tables.comms_nets.filter((n) => n.scope === 'operation' && n.operation_id === opId);
const op = (id: string) => h.db.tables.operations.find((o) => o.id === id)!;

function answers(create: { status: number; json?: unknown } = { status: 201, json: { id: NEW_CH } }): void {
    discord.on(
        route('GET', /^\/guilds\/\d+\/channels$/, () => ({ status: 200, json: [{ id: CAT, name: 'Operations', type: 4, position: 0 }] })),
        route('GET', /^\/guilds\/\d+$/, () => ({ status: 200, json: { name: 'Test Guild' } })),
        route('POST', /^\/guilds\/\d+\/channels$/, () => create),
        route('DELETE', /^\/channels\/\d+$/, () => ({ status: 200, json: {} })),
        route('POST', /^\/guilds\/\d+\/scheduled-events$/, () => ({ status: 200, json: { id: '500000000000000001' } })),
    );
}

beforeEach(() => {
    seedWorld(h.db);
    cache.clear();
    discord.clear();
    answers();
    h.db.tables.settings.push({ organization_id: ORG, key: 'discordConfig', value: { opChannelCategoryId: CAT } });
    h.db.tables.comms_discord_links = [{
        organization_id: ORG, enabled: true, state: 'live', last_heartbeat_at: new Date().toISOString(),
        guild_id: GUILD, keep_op_channels: false, application_id: '800000000000000001', updated_at: new Date().toISOString(),
    }];
    h.db.tables.comms_discord_voice = [];
    for (const o of h.db.tables.operations) o.comms_plan = [];
});

describe('the Comms tab offers Make only where it can be made', () => {
    it('a published op, the bot on, a category named: offered; concluded, planning, no category or the bot off: not', async () => {
        expect(await opChannelMakeable(ORG, 'Scheduled', false)).toBe(true);
        expect(await opChannelMakeable(ORG, 'Active', false)).toBe(true);
        expect(await opChannelMakeable(ORG, 'Concluded', false)).toBe(false);
        expect(await opChannelMakeable(ORG, 'Planning', false)).toBe(false);
        h.db.tables.comms_discord_links[0].enabled = false;
        expect(await opChannelMakeable(ORG, 'Active', false)).toBe(false);
        h.db.tables.comms_discord_links[0].enabled = true;
        h.db.tables.settings = h.db.tables.settings.filter((s) => s.key !== 'discordConfig');
        expect(await opChannelMakeable(ORG, 'Active', false)).toBe(false);
    });

    it('roster only: never for a PIN operation', async () => {
        expect(await opChannelMakeable(ORG, 'Active', true)).toBe(false);
        expect(await opChannelMakeable(ORG, 'Scheduled', true)).toBe(false);
    });
});

describe('made on publish, never blocking it', () => {
    it('no op category named: nothing is sent and nothing written', async () => {
        h.db.tables.settings = h.db.tables.settings.filter((s) => s.key !== 'discordConfig');
        expect(await makeOpChannel(ORG, OP_LIVE, M.dispatcher)).toEqual({ ok: false, skipped: 'no_category' });
        expect(discord.sent()).toEqual([]);
        expect(opNets(OP_LIVE)).toEqual([]);
    });

    it('the bot off: nothing is sent and nothing written', async () => {
        h.db.tables.comms_discord_links[0].enabled = false;
        expect(await makeOpChannel(ORG, OP_LIVE, M.dispatcher)).toEqual({ ok: false, skipped: 'off' });
        expect(discord.sent()).toEqual([]);
    });

    it('a channel under the category, named for the op; its row ours; a comms-plan entry; made once', async () => {
        expect(await makeOpChannel(ORG, OP_LIVE, M.dispatcher)).toEqual({ ok: true, channelId: NEW_CH, made: true });
        expect(creates()).toEqual([expect.objectContaining({ body: { name: 'Op Nightfall', type: 2, parent_id: CAT } })]);
        expect(opNets(OP_LIVE)).toEqual([expect.objectContaining({ carrier: 'discord_voice', discord_channel_id: NEW_CH, discord_channel_ours: true, created_by: M.dispatcher })]);
        expect(op(OP_LIVE).comms_plan).toEqual([expect.objectContaining({ id: OP_CHANNEL_PLAN_ID, provider: 'discord_voice', discordChannelId: NEW_CH })]);
        expect(await makeOpChannel(ORG, OP_LIVE, M.dispatcher)).toEqual({ ok: true, channelId: NEW_CH, made: false });
        expect(creates()).toHaveLength(1);
    });

    it('a classified operation: op-xxxxxx, and its name never reaches Discord', async () => {
        await makeOpChannel(ORG, OP_SECRET, M.dispatcher);
        expect((creates()[0].body as { name: string }).name).toBe('op-222222');
        expect(discord.wire()).not.toContain('Blackbox');
        expect(opChannelName({ id: OP_SECRET, name: 'Op Blackbox' }, true)).toBe('op-222222');
    });

    it('roster only: a PIN operation gets no channel (a voice channel is open to the guild), nothing sent or written', async () => {
        op(OP_LIVE).is_special = true;
        expect(await makeOpChannel(ORG, OP_LIVE, M.dispatcher)).toEqual({ ok: false, skipped: 'pin' });
        expect(discord.sent()).toEqual([]);
        expect(opNets(OP_LIVE)).toEqual([]);
        expect(op(OP_LIVE).comms_plan).toEqual([]);
    });

    it('a PIN operation that still has a channel row: answered PIN, never the channel', async () => {
        h.db.tables.comms_nets.push(overlay({
            id: 'd0d0d0d0-0000-4000-8000-000000000050', organization_id: ORG, scope: 'operation', carrier: 'discord_voice', operation_id: OP_LIVE,
            name: 'op-111111', discord_channel_id: NEW_CH, discord_channel_ours: true,
        }));
        op(OP_LIVE).is_special = true;
        expect(await makeOpChannel(ORG, OP_LIVE, M.dispatcher)).toEqual({ ok: false, skipped: 'pin' });
        await expect(opChannelIdForEmbed(ORG, OP_LIVE)).resolves.toBeNull();
    });

    it('a marker, or a restriction read that failed, is classified too (fails closed)', async () => {
        h.db.failNext.push({ table: 'operation_limiting_markers', verb: 'select' });
        await makeOpChannel(ORG, OP_LIVE, M.dispatcher);
        expect((creates()[0].body as { name: string }).name).toBe('op-111111');
        expect(discord.wire()).not.toContain('Nightfall');
    });

    it('Discord failing or the bot lacking Manage channels: words, never a throw', async () => {
        answers({ status: 500, json: { message: 'internal <<DISCORD-TEXT>>' } });
        expect(await makeOpChannel(ORG, OP_LIVE, M.dispatcher)).toEqual({ ok: false, words: OP_CHANNEL_WORDS.failed });
        answers({ status: 403, json: { code: 50013, message: 'Missing Permissions' } });
        expect(await makeOpChannel(ORG, OP_LIVE, M.dispatcher)).toEqual({ ok: false, words: OP_CHANNEL_WORDS.missingPermission });
        discord.on(() => { throw new Error('network down'); });
        expect(await makeOpChannel(ORG, OP_LIVE, M.dispatcher)).toEqual({ ok: false, words: OP_CHANNEL_WORDS.failed });
        expect(opNets(OP_LIVE)).toEqual([]);
    });

    it('our own reads failing (the link, the category): words, never a throw, so the publish stands', async () => {
        h.db.failNext.push({ table: 'comms_discord_links', verb: 'select' });
        await expect(makeOpChannel(ORG, OP_LIVE, M.dispatcher)).resolves.toEqual({ ok: false, words: OP_CHANNEL_WORDS.failed });
        h.db.failNext.push({ table: 'settings', verb: 'select' });
        await expect(makeOpChannel(ORG, OP_LIVE, M.dispatcher)).resolves.toEqual({ ok: false, words: OP_CHANNEL_WORDS.failed });
        expect(discord.sent()).toEqual([]);
    });

    it('our row not written: the channel just made is taken away again, never left unowned', async () => {
        h.db.failNext.push({ table: 'comms_nets', verb: 'insert' });
        expect(await makeOpChannel(ORG, OP_LIVE, M.dispatcher)).toEqual({ ok: false, words: OP_CHANNEL_WORDS.failed });
        expect(deletes().map((r) => r.path)).toEqual([`/channels/${NEW_CH}`]);
    });
});

describe('the embed and the event point at it', () => {
    it('the embed carries the channel\'s link, restricted or not', () => {
        for (const restricted of [false, true]) {
            const embed = buildOperationAnnouncementEmbed({ name: 'Op Nightfall', restricted, voiceChannelId: NEW_CH });
            expect(embed.fields).toContainEqual({ name: 'Voice', value: `<#${NEW_CH}>`, inline: false });
        }
        expect(buildOperationAnnouncementEmbed({ name: 'Op Nightfall' }).fields.some((f: { name: string }) => f.name === 'Voice')).toBe(false);
    });

    it('the scheduled event happens in the channel (VOICE)', async () => {
        await createGuildScheduledEvent({
            name: 'Op Nightfall', scheduledStart: new Date(Date.now() + 3_600_000).toISOString(), scheduledEnd: new Date(Date.now() + 7_200_000).toISOString(),
            locationUrl: 'https://org.example', organizationId: ORG, voiceChannelId: NEW_CH,
        });
        const sentEvent = discord.sent().find((r) => r.path.endsWith('/scheduled-events'))!;
        expect(sentEvent.body).toMatchObject({ entity_type: 2, channel_id: NEW_CH, entity_metadata: null });
    });
});

describe('made once (two makes at once: publish and a Retry)', () => {
    it('each makes a channel; the later one is taken away again, its row with it, and both answer the one that stands', async () => {
        let n = 0;
        discord.on(
            route('GET', /^\/guilds\/\d+\/channels$/, () => ({ status: 200, json: [{ id: CAT, name: 'Operations', type: 4, position: 0 }] })),
            route('GET', /^\/guilds\/\d+$/, () => ({ status: 200, json: { name: 'Test Guild' } })),
            route('POST', /^\/guilds\/\d+\/channels$/, () => ({ status: 201, json: { id: n++ === 0 ? NEW_CH : '700000000000000060' } })),
            route('DELETE', /^\/channels\/\d+$/, () => ({ status: 200, json: {} })),
        );
        const [a, b] = await Promise.all([makeOpChannel(ORG, OP_LIVE, M.dispatcher), makeOpChannel(ORG, OP_LIVE, M.dispatcher)]);
        expect(creates()).toHaveLength(2);
        expect(deletes().map((r) => r.path)).toEqual(['/channels/700000000000000060']);
        expect(opNets(OP_LIVE).map((r) => r.discord_channel_id)).toEqual([NEW_CH]);
        expect([a, b].map((r) => (r.ok ? r.channelId : null))).toEqual([NEW_CH, NEW_CH]);
        expect([a, b].filter((r) => r.ok && r.made)).toHaveLength(1);
        expect(op(OP_LIVE).comms_plan).toEqual([expect.objectContaining({ discordChannelId: NEW_CH })]);
    });

    it('when the later channel could not be taken away, every reader names the one that stands (the oldest), never the later one', async () => {
        const row = (id: string, ch: string, at: string) => overlay({ id, organization_id: ORG, scope: 'operation', carrier: 'discord_voice', discord_channel_id: ch, discord_channel_ours: true, operation_id: OP_LIVE, name: 'Op', created_at: at });
        h.db.tables.comms_nets.push(row('d0d0d0d0-0000-4000-8000-0000000000a1', NEW_CH, '2026-11-21T10:00:00.000Z'), row('d0d0d0d0-0000-4000-8000-0000000000a2', '700000000000000060', '2026-11-21T10:00:01.000Z'));
        expect(await opChannelIdForEmbed(ORG, OP_LIVE)).toBe(NEW_CH);
    });
});

describe('deleted or unpublished before it ran: the channel goes with it', () => {
    const LIVE_NET = 'd0d0d0d0-0000-4000-8000-000000000050';
    beforeEach(() => {
        h.db.tables.comms_nets.push(overlay({
            id: LIVE_NET, organization_id: ORG, scope: 'operation', carrier: 'discord_voice', operation_id: OP_LIVE, name: 'Op Nightfall',
            discord_channel_id: NEW_CH, discord_channel_ours: true,
        }));
        op(OP_LIVE).comms_plan = [{ id: OP_CHANNEL_PLAN_ID, provider: 'discord_voice', label: 'Op Nightfall', discordChannelId: NEW_CH }];
    });

    it('ours: the channel, its row and its plan entry go', async () => {
        await expect(dropOpChannelBeforeRun(ORG, OP_LIVE)).resolves.toBe(true);
        expect(deletes().map((r) => r.path)).toEqual([`/channels/${NEW_CH}`]);
        expect(opNets(OP_LIVE)).toEqual([]);
        expect(op(OP_LIVE).comms_plan).toEqual([]);
    });

    it('Keep op channels on, the bot off, or a channel MyRSI did not make: nothing is deleted', async () => {
        h.db.tables.comms_discord_links[0].keep_op_channels = true;
        await expect(dropOpChannelBeforeRun(ORG, OP_LIVE)).resolves.toBe(false);
        h.db.tables.comms_discord_links[0].keep_op_channels = false;
        h.db.tables.comms_discord_links[0].enabled = false;
        await expect(dropOpChannelBeforeRun(ORG, OP_LIVE)).resolves.toBe(false);
        h.db.tables.comms_discord_links[0].enabled = true;
        h.db.tables.comms_nets.find((r) => r.id === LIVE_NET)!.discord_channel_ours = false;
        await expect(dropOpChannelBeforeRun(ORG, OP_LIVE)).resolves.toBe(false);
        expect(deletes()).toEqual([]);
        expect(opNets(OP_LIVE)).toHaveLength(1);
    });

    it('Discord refusing the delete: the row stays (still ours to take away), and nothing throws', async () => {
        discord.on(route('DELETE', /^\/channels\/\d+$/, () => ({ status: 500, json: {} })));
        await expect(dropOpChannelBeforeRun(ORG, OP_LIVE)).resolves.toBe(false);
        expect(opNets(OP_LIVE)).toHaveLength(1);
    });
});

describe('removed after it concludes: only ours, only on the count shown', () => {
    beforeEach(() => {
        h.db.tables.comms_nets.push(overlay({
            id: DONE_NET, organization_id: ORG, scope: 'operation', carrier: 'discord_voice', operation_id: OP_DONE, name: 'Op Sunrise',
            discord_channel_id: DONE_CH, discord_channel_ours: true,
        }));
        op(OP_DONE).comms_plan = [{ id: OP_CHANNEL_PLAN_ID, provider: 'discord_voice', label: 'Op Sunrise', discordChannelId: DONE_CH }];
        h.db.tables.comms_discord_voice = [
            { organization_id: ORG, discord_user_id: '200000000000000002', channel_id: DONE_CH, net_id: DONE_NET, user_id: M.onDuty },
            { organization_id: ORG, discord_user_id: '300000000000000001', channel_id: DONE_CH, net_id: DONE_NET, user_id: null },
        ];
    });

    it('the offer, with the worker\'s count', async () => {
        expect(await readOpChannel(ORG, OP_DONE, 'Concluded')).toEqual({
            channelId: DONE_CH, joinHref: `https://discord.com/channels/${GUILD}/${DONE_CH}`, ours: true, inChannel: 2,
            // Who is in it, for the Run tab beside the ORBAT: members by id, the unlinked as a count only.
            people: { userIds: [M.onDuty], notLinked: 1 }, offerRemove: true, watched: true,
        });
    });

    it('keep op channels: no offer, and a press is refused', async () => {
        h.db.tables.comms_discord_links[0].keep_op_channels = true;
        expect((await readOpChannel(ORG, OP_DONE, 'Concluded'))?.offerRemove).toBe(false);
        // Said as what it is: the org keeps them, not "MyRSI didn't make that channel".
        expect(await removeOpChannel(ORG, OP_DONE, 'Concluded', 2)).toEqual({ ok: false, words: OP_CHANNEL_WORDS.kept });
        expect(deletes()).toEqual([]);
    });

    it('the worker unseen: no count (never a zero it cannot vouch for), and no removal', async () => {
        h.db.tables.comms_discord_links[0].last_heartbeat_at = new Date(Date.now() - 120_000).toISOString();
        expect((await readOpChannel(ORG, OP_DONE, 'Concluded'))?.inChannel).toBeNull();
        expect((await readOpChannel(ORG, OP_DONE, 'Concluded'))?.people).toBeNull();
        expect(await removeOpChannel(ORG, OP_DONE, 'Concluded', 2)).toEqual({ ok: false, words: OP_CHANNEL_WORDS.unseen });
        expect(deletes()).toEqual([]);
    });

    it('the count moved since it was shown: refused with the new count, nothing deleted', async () => {
        expect(await removeOpChannel(ORG, OP_DONE, 'Concluded', 1)).toEqual({ ok: false, words: OP_CHANNEL_WORDS.countMoved, inChannel: 2 });
        expect(deletes()).toEqual([]);
    });

    it('a channel MyRSI did not make is never deleted', async () => {
        h.db.tables.comms_nets.find((n) => n.id === DONE_NET)!.discord_channel_ours = false;
        expect(await removeOpChannel(ORG, OP_DONE, 'Concluded', 2)).toEqual({ ok: false, words: OP_CHANNEL_WORDS.notOurs });
        expect(deletes()).toEqual([]);
    });

    it('before it concludes: refused', async () => {
        expect((await removeOpChannel(ORG, OP_DONE, 'Active', 2)).ok).toBe(false);
        expect(deletes()).toEqual([]);
    });

    it('ours, concluded, the count unmoved: the channel, its row and its plan entry go', async () => {
        expect(await removeOpChannel(ORG, OP_DONE, 'Concluded', 2)).toEqual({ ok: true });
        expect(deletes().map((r) => r.path)).toEqual([`/channels/${DONE_CH}`]);
        expect(opNets(OP_DONE)).toEqual([]);
        expect(op(OP_DONE).comms_plan).toEqual([]);
    });
});

describe('PIN, renames and what the posts point at (review fixes 2026-11-21)', () => {
    const NET = 'd0d0d0d0-0000-4000-8000-000000000050';
    const patches = () => discord.sent().filter((r) => r.method === 'PATCH' && r.path.startsWith('/channels/'));
    const patchAnswers = (status: number) => discord.on(route('PATCH', /^\/channels\/\d+$/, () => ({ status, json: status === 200 ? {} : { message: 'refused' } })));
    const seedNet = (name: string, ours = true) => {
        h.db.tables.comms_nets.push(overlay({
            id: NET, organization_id: ORG, scope: 'operation', carrier: 'discord_voice', operation_id: OP_LIVE, name,
            discord_channel_id: NEW_CH, discord_channel_ours: ours,
        }));
        op(OP_LIVE).comms_plan = [{ id: OP_CHANNEL_PLAN_ID, provider: 'discord_voice', label: name, discordChannelId: NEW_CH }];
    };
    beforeEach(() => { patchAnswers(200); });

    it('made PIN: the channel MyRSI made goes, its row and plan entry with it, with Keep op channels on and the bot off all the same', async () => {
        seedNet('Op Nightfall');
        h.db.tables.comms_discord_links[0].keep_op_channels = true;
        h.db.tables.comms_discord_links[0].enabled = false;
        op(OP_LIVE).is_special = true;
        await expect(dropOpChannelForPin(ORG, OP_LIVE)).resolves.toBeNull();
        expect(deletes().map((r) => r.path)).toEqual([`/channels/${NEW_CH}`]);
        expect(opNets(OP_LIVE)).toEqual([]);
        expect(op(OP_LIVE).comms_plan).toEqual([]);
    });

    it('made PIN: a channel MyRSI did not make stays; Discord refusing the delete keeps the row and says so', async () => {
        seedNet('Op Nightfall', false);
        await expect(dropOpChannelForPin(ORG, OP_LIVE)).resolves.toBeNull();
        expect(deletes()).toEqual([]);
        h.db.tables.comms_nets.find((r) => r.id === NET)!.discord_channel_ours = true;
        discord.on(route('DELETE', /^\/channels\/\d+$/, () => ({ status: 500, json: {} })));
        await expect(dropOpChannelForPin(ORG, OP_LIVE)).resolves.toBe(OP_CHANNEL_WORDS.pinNotRemoved);
        expect(opNets(OP_LIVE)).toHaveLength(1);
    });

    it('a rename to the name the channel already holds sends nothing (Discord takes two renames a channel in ten minutes)', async () => {
        seedNet('Op Nightfall');
        await expect(renameOpChannel(ORG, OP_LIVE, true)).resolves.toBeNull();
        await expect(renameOpChannel(ORG, OP_LIVE, false)).resolves.toBeNull();
        expect(patches()).toEqual([]);
    });

    it('a coding rename Discord refuses: words, the row keeps its old name, and the posts point at no channel until one lands', async () => {
        seedNet('Op Nightfall');
        op(OP_LIVE).clearance_level = 2;
        await expect(opChannelIdForEmbed(ORG, OP_LIVE)).resolves.toBeNull();
        patchAnswers(429);
        await expect(renameOpChannel(ORG, OP_LIVE, true)).resolves.toBe(OP_CHANNEL_WORDS.renameFailed);
        expect(patches()).toHaveLength(1);
        expect(opNets(OP_LIVE)[0]).toMatchObject({ name: 'Op Nightfall' });
        await expect(opChannelIdForEmbed(ORG, OP_LIVE)).resolves.toBeNull();
        patchAnswers(200);
        await expect(renameOpChannel(ORG, OP_LIVE, true)).resolves.toBeNull();
        expect(patches()).toHaveLength(2);
        expect(opNets(OP_LIVE)[0]).toMatchObject({ name: 'op-111111' });
        await expect(opChannelIdForEmbed(ORG, OP_LIVE)).resolves.toBe(NEW_CH);
    });

    it('the bot off: a rename that is due is not sent, the words say the name waits, and the posts point at no channel', async () => {
        seedNet('Op Nightfall');
        op(OP_LIVE).clearance_level = 2;
        h.db.tables.comms_discord_links[0].enabled = false;
        await expect(renameOpChannel(ORG, OP_LIVE, true)).resolves.toBe(OP_CHANNEL_WORDS.renameBotOff);
        expect(patches()).toEqual([]);
        await expect(opChannelIdForEmbed(ORG, OP_LIVE)).resolves.toBeNull();
    });

    it('an open operation points at its channel whatever it is called; a PIN one never', async () => {
        seedNet('Old name');
        await expect(opChannelIdForEmbed(ORG, OP_LIVE)).resolves.toBe(NEW_CH);
        op(OP_LIVE).is_special = true;
        await expect(opChannelIdForEmbed(ORG, OP_LIVE)).resolves.toBeNull();
    });

    it('Make on a coded operation whose channel kept an old name: named the code first, or words and no channel when Discord refuses', async () => {
        seedNet('Op Nightfall');
        op(OP_LIVE).clearance_level = 2;
        patchAnswers(429);
        await expect(makeOpChannel(ORG, OP_LIVE, M.dispatcher)).resolves.toEqual({ ok: false, words: OP_CHANNEL_WORDS.renameFailed });
        patchAnswers(200);
        await expect(makeOpChannel(ORG, OP_LIVE, M.dispatcher)).resolves.toEqual({ ok: true, channelId: NEW_CH, made: false });
        expect(opNets(OP_LIVE)[0]).toMatchObject({ name: 'op-111111' });
        expect(creates()).toEqual([]);
    });
});

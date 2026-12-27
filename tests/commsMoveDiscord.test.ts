// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { FakeVoiceDb } from './fixtures/commsVoiceDb';

// =============================================================================
// comms:move onto a Discord voice net. The real lib/radio.ts moveMembers, lib/db/commsHear.ts (each target's hearableNets),
// lib/db/commsVoice.ts createMoves and lib/db/commsDiscord.ts against the voice fixture; Discord at the fetch. The three outcomes from
// the worker's reading; the worker unseen refuses with nothing written; Discord's 50013 in words with the order withdrawn and nobody
// told; a lead only their own unit; each target's own hear rule.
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
}));
vi.mock('../lib/pushTransport.js', () => ({ deliverPush: async () => undefined, loadRecipientProfiles: async () => new Map() }));

const { makeFakeDiscord, route } = await import('./helpers/fakeDiscordRest');
const discord = makeFakeDiscord();
// A test may hold Discord's answer to a private message (`held`) until it lets it go: the wait below is then shown to be the
// delivery's own end, never a stretch of the clock.
let held: Promise<void> | null = null;
vi.stubGlobal('fetch', async (...args: Parameters<typeof discord.fetch>) => {
    const answer = discord.fetch(...args);
    if (held !== null && /\/channels\/\d+\/messages$/.test(String(args[0]))) await held;
    return answer;
});

const { moveMembers, MOVE_NOT_YOUR_UNIT_WORDS } = await import('../lib/radio');
const { getVoiceInbox, answerMove, MOVE_GONE_WORDS, DISCORD_INVITE_BODY } = await import('../lib/db/commsVoice');
const { notify, noticeDeliveriesSettled } = await import('../lib/db/notifications');
const { parseVoiceInbox } = await import('../lib/commsVoice');
const { DISCORD_MOVE_WORDS } = await import('../lib/commsBot/moves');
const { commsMoveLimiter } = await import('../lib/authRateLimit');
const { cache } = await import('../lib/cache');
const { RenderableDenial, SecurityDenial } = await import('../lib/errors');
const W = await import('./fixtures/commsVoiceWorld');
const { ORG, M, seedWorld, overlay, seedLease, isoIn } = W;

const GUILD = '900000000000000001';
const HANGAR_CH = '700000000000000001';
const RESCUE_CH = '700000000000000002';
const HANGAR = 'd0d0d0d0-0000-4000-8000-000000000001';
const RESCUE = 'd0d0d0d0-0000-4000-8000-000000000002';
const ROOM = `discord-voice-${HANGAR_CH}`;
const discordIdOf = (id: number): string => `2000000000000000${String(id).padStart(2, '0')}`;

function seeDiscord(heartbeatAgoMs = 5_000): void {
    h.db.tables.comms_discord_links = [{
        organization_id: ORG, enabled: true, state: 'live', last_heartbeat_at: new Date(Date.now() - heartbeatAgoMs).toISOString(),
        guild_id: GUILD, keep_op_channels: false, application_id: '800000000000000001', updated_at: new Date().toISOString(),
    }];
}

function inVoice(userId: number, channelId: string, netId: string): void {
    (h.db.tables.comms_discord_voice ||= []).push({ organization_id: ORG, discord_user_id: discordIdOf(userId), channel_id: channelId, net_id: netId, user_id: userId });
}

const moveRows = () => h.db.tables.comms_moves;
const told = () => h.db.tables.notifications.filter((n) => n.source === 'comms_move');
const patches = () => discord.sent().filter((r) => r.method === 'PATCH' && r.path.startsWith(`/guilds/${GUILD}/members/`));

beforeEach(() => {
    seedWorld(h.db);
    cache.clear();
    commsMoveLimiter._reset?.();
    discord.clear();
    discord.on(route('PATCH', /^\/guilds\/\d+\/members\/\d+$/, () => ({ status: 200, json: {} })));
    h.db.tables.comms_nets.push(
        overlay({ id: HANGAR, organization_id: ORG, scope: 'standing', carrier: 'discord_voice', name: 'Hangar Bay', discord_channel_id: HANGAR_CH, sort_order: 40 }),
        overlay({ id: RESCUE, organization_id: ORG, scope: 'standing', carrier: 'discord_voice', name: 'Rescue Voice', discord_channel_id: RESCUE_CH, sort_order: 50 }),
    );
    h.db.tables.comms_discord_voice = [];
    seeDiscord();
});

// What a test's notices send after it has answered (the push, a private message, a channel post) has run before the next test
// starts, so nothing one test sent reaches another's record of what left for Discord.
afterEach(async () => {
    held = null;
    await noticeDeliveriesSettled();
});

describe('the three outcomes, from the worker\'s reading', () => {
    it('on Discord voice and on duty: moved, and Discord moves them at once into the net\'s channel', async () => {
        inVoice(M.onDuty, RESCUE_CH, RESCUE);
        const out = await moveMembers(ORG, M.dispatcher, { targetUserIds: [M.onDuty], roomName: ROOM, reason: null });
        expect(out).toEqual([expect.objectContaining({ targetUserId: M.onDuty, outcome: 'moved' })]);
        expect(patches()).toEqual([expect.objectContaining({ path: `/guilds/${GUILD}/members/${discordIdOf(M.onDuty)}`, body: { channel_id: HANGAR_CH } })]);
        expect(moveRows()).toEqual([expect.objectContaining({ room: ROOM, from_room: `discord-voice-${RESCUE_CH}`, outcome: 'moved', state: 'open', net_name: 'Hangar Bay' })]);
        expect(told()).toHaveLength(1);
    });

    it('on Discord voice and off duty: asked, owed work, and nobody is moved yet', async () => {
        inVoice(M.offDuty, RESCUE_CH, RESCUE);
        const out = await moveMembers(ORG, M.dispatcher, { targetUserIds: [M.offDuty], roomName: ROOM, reason: null });
        expect(out[0].outcome).toBe('asked');
        expect(moveRows()).toEqual([expect.objectContaining({ outcome: 'asked', state: 'open' })]);
        expect(told()).toEqual([expect.objectContaining({ kind: 'action' })]);
        expect(patches()).toEqual([]);
    });

    it('not in a bound channel: invited, and nobody is moved', async () => {
        const out = await moveMembers(ORG, M.dispatcher, { targetUserIds: [M.onDuty], roomName: ROOM, reason: null });
        expect(out[0].outcome).toBe('invited');
        expect(patches()).toEqual([]);
    });

    it('Discord would not move them (they left voice in between): invited instead, never a claim they were moved', async () => {
        inVoice(M.onDuty, RESCUE_CH, RESCUE);
        discord.on(route('PATCH', /members/, () => ({ status: 400, json: { code: 40032, message: 'Target user is not connected to voice.' } })));
        const out = await moveMembers(ORG, M.dispatcher, { targetUserIds: [M.onDuty], roomName: ROOM, reason: null });
        expect(out[0].outcome).toBe('invited');
        expect(moveRows()[0]).toMatchObject({ outcome: 'invited', state: 'open' });
    });
});

describe('the dock\'s inbox while a Discord order is open', () => {
    const CALL = 'e0e0e0e0-0000-4000-8000-000000000001';
    beforeEach(() => {
        seedLease(h.db, M.onDuty, ORG, { talk: 'radio-unit-10' });
        h.db.tables.comms_net_calls = [{
            id: CALL, organization_id: ORG, room: 'radio-unit-10', net_name: 'Unit 10', sender_id: M.dispatcher, body: 'All stations, check in',
            reached: 1, created_at: isoIn(-1_000), expires_at: isoIn(60_000),
        }];
    });
    const dock = async () => parseVoiceInbox(await getVoiceInbox(ORG, { id: M.onDuty }));

    it('invited onto a Discord net: the order is told by its bell alone, the inbox still parses and the pinned call still shows', async () => {
        await moveMembers(ORG, M.dispatcher, { targetUserIds: [M.onDuty], roomName: ROOM, reason: null });
        expect(moveRows()).toEqual([expect.objectContaining({ room: ROOM, state: 'open' })]);
        const inbox = await dock();
        expect(inbox).not.toBeNull();
        expect(inbox!.moves).toEqual([]);
        expect(inbox!.calls.map((c) => c.id)).toEqual([CALL]);
    });

    it('moved off another Discord channel (the order from a discord-voice- room): the same', async () => {
        inVoice(M.onDuty, RESCUE_CH, RESCUE);
        await moveMembers(ORG, M.dispatcher, { targetUserIds: [M.onDuty], roomName: ROOM, reason: null });
        expect(moveRows()).toEqual([expect.objectContaining({ from_room: `discord-voice-${RESCUE_CH}`, outcome: 'moved', state: 'open' })]);
        const inbox = await dock();
        expect(inbox).not.toBeNull();
        expect(inbox!.moves).toEqual([]);
        expect(inbox!.calls.map((c) => c.id)).toEqual([CALL]);
    });

    it('any order the dock cannot draw (a radio- room ordered from a Discord channel) is left out, never the whole inbox refused', async () => {
        h.db.tables.comms_moves.push({
            id: 'f0f0f0f0-0000-4000-8000-000000000001', organization_id: ORG, batch_id: 'f0f0f0f0-0000-4000-8000-000000000002',
            actor_id: M.dispatcher, target_user_id: M.onDuty, room: 'radio-unit-10', net_name: 'Unit 10', from_room: `discord-voice-${RESCUE_CH}`,
            reason: null, outcome: 'invited', state: 'open', created_at: isoIn(-1_000), expires_at: isoIn(60_000),
        });
        const inbox = await dock();
        expect(inbox).not.toBeNull();
        expect(inbox!.moves).toEqual([]);
        expect(inbox!.calls.map((c) => c.id)).toEqual([CALL]);
    });
});

describe('An ask onto a Discord net, answered from the dock', () => {
    const ask = async () => {
        inVoice(M.offDuty, RESCUE_CH, RESCUE);
        await moveMembers(ORG, M.dispatcher, { targetUserIds: [M.offDuty], roomName: ROOM, reason: null });
        return String(moveRows()[0].id);
    };

    it('the dock\'s inbox shows the ask, and it parses', async () => {
        await ask();
        const inbox = parseVoiceInbox(await getVoiceInbox(ORG, { id: M.offDuty }));
        expect(inbox?.moves).toEqual([expect.objectContaining({ outcome: 'asked', room: ROOM, fromRoom: `discord-voice-${RESCUE_CH}`, netName: 'Hangar Bay' })]);
    });

    it('accepted while still in Discord voice: the bot moves them into the net\'s channel, the ask resolved', async () => {
        const id = await ask();
        expect(await answerMove(ORG, M.offDuty, id, 'accept')).toEqual({ state: 'accepted', movedInDiscord: true });
        expect(patches()).toEqual([expect.objectContaining({ path: `/guilds/${GUILD}/members/${discordIdOf(M.offDuty)}`, body: { channel_id: HANGAR_CH } })]);
        expect(told()[0]).toMatchObject({ resolved_by: `user:${M.offDuty}` });
    });

    it('accepted after leaving Discord voice: the channel\'s own address to join it, nobody moved', async () => {
        const id = await ask();
        h.db.tables.comms_discord_voice = [];
        expect(await answerMove(ORG, M.offDuty, id, 'accept')).toEqual({ state: 'accepted', joinHref: `https://discord.com/channels/${GUILD}/${HANGAR_CH}` });
        expect(patches()).toEqual([]);
    });

    it('accepted by a member who no longer hears the net, or while Discord is not seen: refused with nothing written', async () => {
        const id = await ask();
        h.db.tables.users.find((u) => u.id === M.offDuty)!.deleted_at = '2026-11-01T00:00:00Z';
        await expect(answerMove(ORG, M.offDuty, id, 'accept')).rejects.toThrow(MOVE_GONE_WORDS);
        h.db.tables.users.find((u) => u.id === M.offDuty)!.deleted_at = null;
        seeDiscord(120_000);
        await expect(answerMove(ORG, M.offDuty, id, 'accept')).rejects.toThrow(DISCORD_MOVE_WORDS.unseen);
        expect(moveRows()[0]).toMatchObject({ state: 'open' });
        expect(patches()).toEqual([]);
    });

    it('declined: no Discord read and no move', async () => {
        const id = await ask();
        seeDiscord(120_000);
        expect(await answerMove(ORG, M.offDuty, id, 'decline')).toEqual({ state: 'declined' });
        expect(patches()).toEqual([]);
    });
});

describe('An invite onto a Discord net is joined in Discord', () => {
    const dms = () => discord.sent().filter((r) => r.method === 'POST' && /^\/channels\/\d+\/messages$/.test(r.path));
    beforeEach(() => {
        h.db.tables.settings.push({ organization_id: ORG, key: 'discordConfig', value: { botToken: 'set' } });
        h.db.tables.notification_preferences = [{ organization_id: ORG, user_id: M.onDuty, discord_ops_duty: true, discord_dm_channel_id: '650000000000000001' }];
        discord.on(
            route('PATCH', /^\/guilds\/\d+\/members\/\d+$/, () => ({ status: 200, json: {} })),
            route('POST', /^\/channels\/\d+\/messages$/, () => ({ status: 200, json: { id: '660000000000000001' } })),
        );
    });

    it('the bell says so, and the private message (the member\'s own switch on) carries the channel\'s own address', async () => {
        await moveMembers(ORG, M.dispatcher, { targetUserIds: [M.onDuty], roomName: ROOM, reason: null });
        await noticeDeliveriesSettled();
        expect(told()).toEqual([expect.objectContaining({ title: "Invitation to join Hangar Bay", body: DISCORD_INVITE_BODY, link: 'radio' })]);
        // The bell row carries the channel's address too, so opening it opens the channel, not an empty dock.
        expect(told()[0].metadata).toEqual({ discordJoinHref: `https://discord.com/channels/${GUILD}/${HANGAR_CH}` });
        expect(dms()).toHaveLength(1);
        expect(String((dms()[0].body as { content: string }).content)).toBe(`Invitation to join Hangar Bay\nhttps://discord.com/channels/${GUILD}/${HANGAR_CH}`);
    });

    it('the private message is waited for to its own end, never by the clock: while Discord holds its answer the wait holds too', async () => {
        // Another member than the test above, whose hour for this kind and source is already running (the throttle is the process's).
        h.db.tables.notification_preferences = [{ organization_id: ORG, user_id: M.noUnit, discord_ops_duty: true, discord_dm_channel_id: '650000000000000002' }];
        let letGo!: () => void;
        held = new Promise<void>((r) => { letGo = r; });
        let reached!: () => void;
        const atDiscord = new Promise<void>((r) => { reached = r; });
        discord.on(route('POST', /^\/channels\/\d+\/messages$/, () => { reached(); return { status: 200, json: { id: '660000000000000002' } }; }));
        await moveMembers(ORG, M.dispatcher, { targetUserIds: [M.noUnit], roomName: ROOM, reason: null });
        let settled = false;
        const waited = noticeDeliveriesSettled().then(() => { settled = true; });
        await atDiscord;
        await new Promise((r) => setTimeout(r, 0));
        // Discord has the message and has not answered it: the delivery has not run, so the wait has not ended.
        expect(settled).toBe(false);
        letGo();
        await waited;
        expect(dms()).toEqual([expect.objectContaining({ path: '/channels/650000000000000002/messages' })]);
    });

    it('the switch off: no private message', async () => {
        h.db.tables.notification_preferences = [{ organization_id: ORG, user_id: M.onDuty, discord_ops_duty: false }];
        await moveMembers(ORG, M.dispatcher, { targetUserIds: [M.onDuty], roomName: ROOM, reason: null });
        await noticeDeliveriesSettled();
        expect(dms()).toEqual([]);
    });

    it('notify takes no other address in its place', async () => {
        await expect(notify({
            organizationId: ORG, to: { users: [M.onDuty] }, kind: 'fyi', category: 'ops_duty', type: 'comms_move', title: 'x',
            discordJoinHref: 'https://evil.example/channels/1/2',
        })).rejects.toThrow(/discordJoinHref/);
    });
});

describe('the worker unseen, and Discord refusing the bot', () => {
    it('a heartbeat older than 90 s: refused in words, nothing written, nothing sent', async () => {
        seeDiscord(120_000);
        inVoice(M.onDuty, RESCUE_CH, RESCUE);
        const e = await moveMembers(ORG, M.dispatcher, { targetUserIds: [M.onDuty], roomName: ROOM, reason: null }).catch((x) => x);
        expect(e).toBeInstanceOf(RenderableDenial);
        expect(e.message).toBe(DISCORD_MOVE_WORDS.unseen);
        expect(moveRows()).toEqual([]);
        expect(discord.sent()).toEqual([]);
    });

    it('the bot off: refused the same way', async () => {
        h.db.tables.comms_discord_links[0].enabled = false;
        const e = await moveMembers(ORG, M.dispatcher, { targetUserIds: [M.onDuty], roomName: ROOM, reason: null }).catch((x) => x);
        expect(e.message).toBe(DISCORD_MOVE_WORDS.unseen);
        expect(moveRows()).toEqual([]);
    });

    it('50013 (no Move members): the words, the order withdrawn, nobody told', async () => {
        inVoice(M.onDuty, RESCUE_CH, RESCUE);
        discord.on(route('PATCH', /members/, () => ({ status: 403, json: { code: 50013, message: 'Missing Permissions' } })));
        const e = await moveMembers(ORG, M.dispatcher, { targetUserIds: [M.onDuty, M.noUnit], roomName: ROOM, reason: null }).catch((x) => x);
        expect(e.message).toBe(DISCORD_MOVE_WORDS.noMovePermission);
        expect(moveRows().length).toBe(2);
        expect(moveRows().every((r) => r.state === 'withdrawn')).toBe(true);
        expect(told()).toEqual([]);
    });

    it('50013 after someone was moved: the moved stays moved and is told, the refused one is invited, nothing withdrawn', async () => {
        h.db.tables.duty_shifts.push({ id: 'd2', organization_id: ORG, user_id: M.cleared, ended_at: null, ends_at: isoIn(3_600_000) });
        inVoice(M.onDuty, RESCUE_CH, RESCUE);
        inVoice(M.cleared, RESCUE_CH, RESCUE);
        let calls = 0;
        discord.on(route('PATCH', /members/, () => (++calls === 1 ? { status: 200, json: {} } : { status: 403, json: { code: 50013, message: 'Missing Permissions' } })));
        const out = await moveMembers(ORG, M.dispatcher, { targetUserIds: [M.onDuty, M.cleared], roomName: ROOM, reason: null });
        expect(patches()).toHaveLength(2);
        expect(out.map((r) => [r.targetUserId, r.outcome])).toEqual([[M.onDuty, 'moved'], [M.cleared, 'invited']]);
        expect(moveRows().map((r) => [r.target_user_id, r.outcome, r.state])).toEqual([[M.onDuty, 'moved', 'open'], [M.cleared, 'invited', 'open']]);
        expect(told().map((n) => n.user_id).sort()).toEqual([M.onDuty, M.cleared].sort());
    });
});

describe('the door and each target\'s hear rule', () => {
    it('a lead moves only the members of a unit they lead', async () => {
        const e = await moveMembers(ORG, M.lead, { targetUserIds: [M.unit20], roomName: ROOM, reason: null }).catch((x) => x);
        expect(e).toBeInstanceOf(SecurityDenial);
        expect(e.message).toBe(MOVE_NOT_YOUR_UNIT_WORDS);
        expect(moveRows()).toEqual([]);
        const ok = await moveMembers(ORG, M.lead, { targetUserIds: [M.onDuty], roomName: ROOM, reason: null });
        expect(ok[0].outcome).toBe('invited');
    });

    it('a target who does not hear the net (a Client, a banned member) is refused and nothing of theirs is written', async () => {
        inVoice(M.client, RESCUE_CH, RESCUE);
        const out = await moveMembers(ORG, M.dispatcher, { targetUserIds: [M.client, M.banned, M.onDuty], roomName: ROOM, reason: null });
        expect(out.map((r) => r.outcome)).toEqual(['refused', 'refused', 'invited']);
        expect(moveRows().map((r) => r.target_user_id)).toEqual([M.onDuty]);
        expect(patches()).toEqual([]);
    });

    it('a channel no net of this org carries is refused as a room, before anyone is read', async () => {
        const e = await moveMembers(ORG, M.dispatcher, { targetUserIds: [M.onDuty], roomName: 'discord-voice-799999999999999999', reason: null }).catch((x) => x);
        expect(e).toBeInstanceOf(RenderableDenial);
        expect(moveRows()).toEqual([]);
    });
});

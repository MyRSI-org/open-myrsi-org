// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { EamFakeDb } from './fixtures/eamDb';
import type { Harness } from './fixtures/eamHarness';

// =============================================================================
// The composer's reach, before sending (lib/db/eam.ts eamReach).
//   - COUNTS ONLY: no recipient's id or name anywhere in the answer (a list would make the composer a
//     who's-offline probe); nothing about who has the app open;
//   - the figure is the send's own: the same predicate, so "Send to {n}" is what a send writes;
//   - push people and devices from the subscriptions; push "configured" from the server's keys;
//   - nets: LiveKit only; not configured, live with a count, or UNAVAILABLE — never a guessed 0;
//   - Discord: set (with the channel's name), not set, or no bot;
//   - the merge target (a send now updates it) and the count of the last hour;
//   - the action is limited to 20 a minute per member, and refused in words past it.
// =============================================================================

const h = vi.hoisted(() => ({ db: null as unknown as EamFakeDb, x: null as unknown as Harness, noToken: false }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeEamDb } = await import('./fixtures/eamDb');
    h.db = makeEamDb();
    return { supabase: h.db.client, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
});
vi.mock('../lib/db/notifications.js', async () => {
    const { fakeNotify } = await import('./fixtures/eamHarness');
    return { notify: (input: never) => fakeNotify(h.x, input) };
});
vi.mock('../lib/discord.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/discord.js')>();
    return {
        ...actual,
        sendDiscordChannelMessage: async (channelId: string, payload: Record<string, unknown>) => {
            h.x.discordSends.push({ channelId, payload });
            return { messageId: '300000000000000001' };
        },
        editDiscordChannelMessage: async () => ({ ok: true }),
        listGuildChannels: async () => h.x.guildChannels,
    };
});
vi.mock('../lib/secrets.js', async () => (await import('./helpers/secretsMock')).withOrgSecrets({ getOrgSecret: async (_o: string, key: string) => (key === 'DISCORD_BOT_TOKEN' && h.noToken ? null : 'bot-token') }));
vi.mock('../lib/carrierConfig.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/carrierConfig.js')>();
    return { ...actual, readCarrierConfig: async () => h.x.carrier };
});
vi.mock('../lib/livekitRooms.js', () => ({
    listRooms: async () => { const rooms = h.x.rooms; if (rooms instanceof Error) throw rooms; return rooms; },
    listParticipants: async (_u: string, _k: string, _s: string, room: string) => {
        const p = h.x.participants[room];
        if (p instanceof Error) throw p;
        return p ?? [];
    },
}));
// The barrel as the EAM actions use it: the EAM module, and the org's link base (lib/db.ts getOrgTenantUrl).
vi.mock('../lib/db', async () => ({ ...(await import('../lib/db/eam')), getOrgTenantUrl: async () => 'https://owls.myrsi.org' }));

const { eamReach, sendEam, standDownEam, _resetEamNetCache, EamReadUnavailable, EAM_WORDS } = await import('../lib/db/eam');
const { eamActions } = await import('../api/actions/eam');
const { eamReachLimiter } = await import('../lib/authRateLimit');
const { RenderableDenial } = await import('../lib/errors');
const { DISCORD_BOT_NOT_CONFIGURED_MESSAGE } = await import('../lib/discordConfigKeys');
const { freshHarness, seedOrg, RECIPIENTS, rid } = await import('./fixtures/eamHarness');
const { ORG, OTHER_ORG } = await import('./fixtures/eamDb');
const { cache } = await import('../lib/cache');

const T0 = Date.parse('2026-10-02T20:14:00.000Z');
const MIN = 60_000;
const KAEL = { id: 1, name: 'Kael' };
const LIVEKIT = { state: 'configured', url: 'wss://lk.example.com', apiKey: 'k', apiSecret: 's' };
const NAMES = ['Wren', 'Ash', 'Bo', 'Cy', 'Dee', 'Clara', 'Gone', 'Banned', 'Lifted', 'Ops', 'Cmdr', 'Teach', 'Ada', 'Ex', 'Other', 'Stray'];
const VAPID = { pub: process.env.VAPID_PUBLIC_KEY, priv: process.env.VAPID_PRIVATE_KEY };

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
    h.noToken = false;
    h.db.reset();
    h.x = freshHarness(h.db);
    cache.clear();
    _resetEamNetCache();
    eamReachLimiter._reset();
    seedOrg(h.db, T0);
    process.env.VAPID_PUBLIC_KEY = 'pub';
    process.env.VAPID_PRIVATE_KEY = 'priv';
});
afterEach(() => {
    vi.useRealTimers();
    process.env.VAPID_PUBLIC_KEY = VAPID.pub;
    process.env.VAPID_PRIVATE_KEY = VAPID.priv;
});

describe('counts only', () => {
    it('no recipient\'s id or name anywhere — the figures and the transports, nothing else', async () => {
        h.x.carrier = LIVEKIT;
        h.x.rooms = [{ name: 'radio-dispatch', numParticipants: 2 }];
        h.x.participants = { 'radio-dispatch': [{ identity: '5', name: 'Cy' }, { identity: '6', name: 'Dee' }] };
        const r = await eamReach(ORG, KAEL);
        expect(Object.keys(r).sort()).toEqual(['checkedAt', 'discord', 'live', 'nets', 'noPushNoNet', 'overCap', 'push', 'recipients', 'sentLastHour', 'standDown', 'wing']);
        const json = JSON.stringify(r);
        for (const name of NAMES) expect(json, name).not.toContain(name);
        expect(json).not.toMatch(/userId|user_id|recipient_ids|"ids"/);
        expect(r.live).toBeNull();
    });

    it('the figure is what a send writes', async () => {
        const r = await eamReach(ORG, KAEL);
        expect(r).toMatchObject({ recipients: RECIPIENTS.length, overCap: 0 });
        const sent = await sendEam(ORG, KAEL, { body: 'Break off and RTB.', requestId: rid(1) });
        expect(sent.recipients).toBe(r.recipients);
    });

    it('push people and devices come from the subscriptions — a Client\'s device is not counted', async () => {
        const r = await eamReach(ORG, KAEL);
        expect(r.push).toEqual({ people: 2, devices: 3, configured: true });
        delete process.env.VAPID_PRIVATE_KEY;
        expect((await eamReach(ORG, KAEL)).push.configured).toBe(false);
    });
});

describe('nets: LiveKit only, never a guessed 0', () => {
    it('not configured', async () => {
        const r = await eamReach(ORG, KAEL);
        expect(r.nets).toEqual({ state: 'not_configured' });
        expect(r.noPushNoNet).toBe(RECIPIENTS.length - 2);
    });

    it('live: recipients on a net are counted, a Client on one is not, and they leave the not-reached count', async () => {
        h.x.carrier = LIVEKIT;
        h.x.rooms = [{ name: 'radio-dispatch', numParticipants: 3 }, { name: 'someone-elses', numParticipants: 4 }];
        h.x.participants = { 'radio-dispatch': [{ identity: '5' }, { identity: '6' }, { identity: '7' }] };
        const r = await eamReach(ORG, KAEL);
        expect(r.nets).toMatchObject({ state: 'live', people: 2, complete: true });
        expect(r.noPushNoNet).toBe(RECIPIENTS.length - 2 - 2);
    });

    it('LiveKit down is unavailable with the time it checked — never 0', async () => {
        h.x.carrier = LIVEKIT;
        h.x.rooms = new Error('connect ECONNREFUSED');
        const r = await eamReach(ORG, KAEL);
        expect(r.nets).toMatchObject({ state: 'unavailable' });
        expect(r.nets).not.toHaveProperty('people');
        expect((r.nets as { checkedAt: string }).checkedAt).toBe(new Date(T0).toISOString());
    });

    it('unreadable LiveKit settings are unavailable, not "not configured"', async () => {
        h.x.carrier = { state: 'unreadable', why: 'decrypt_failed' };
        expect((await eamReach(ORG, KAEL)).nets).toMatchObject({ state: 'unavailable' });
    });

    it('a room whose people could not be read makes the count incomplete', async () => {
        h.x.carrier = LIVEKIT;
        h.x.rooms = [{ name: 'radio-dispatch', numParticipants: 1 }, { name: 'radio-unit-3', numParticipants: 1 }];
        h.x.participants = { 'radio-dispatch': [{ identity: '5' }], 'radio-unit-3': new Error('timeout') };
        expect((await eamReach(ORG, KAEL)).nets).toMatchObject({ state: 'live', people: 1, complete: false });
    });

    it('LiveKit is read at most once per 15 seconds per org', async () => {
        h.x.carrier = LIVEKIT;
        let reads = 0;
        const rooms = [{ name: 'radio-dispatch', numParticipants: 1 }];
        h.x.participants = { 'radio-dispatch': [{ identity: '5' }] };
        Object.defineProperty(h.x, 'rooms', { get: () => { reads++; return rooms; }, configurable: true });
        await eamReach(ORG, KAEL);
        await eamReach(ORG, KAEL);
        expect(reads).toBe(1);
        vi.setSystemTime(T0 + 16_000);
        await eamReach(ORG, KAEL);
        expect(reads).toBe(2);
    });
});

describe('Discord, the merge target and the rate', () => {
    it('Discord: set with the channel name, not set, no bot', async () => {
        expect((await eamReach(ORG, KAEL)).discord).toEqual({ state: 'set', channelName: 'ops-alerts' });
        h.x.guildChannels = { channels: [], error: DISCORD_BOT_NOT_CONFIGURED_MESSAGE, guildId: null, guildName: null };
        // A bot token with no server bound: postHead posts on the token alone, so the composer offers its ping.
        expect((await eamReach(ORG, KAEL)).discord).toEqual({ state: 'set', channelName: null });
        h.noToken = true;
        expect((await eamReach(ORG, KAEL)).discord).toEqual({ state: 'no_bot' });
        h.db.tables.settings = h.db.tables.settings.filter((s) => s.key !== 'discordConfig');
        expect((await eamReach(ORG, KAEL)).discord).toEqual({ state: 'not_set' });
    });

    it('unreadable settings fail the reach rather than guess the Discord tile', async () => {
        h.db.fail = (c) => (c.table === 'settings' ? { code: 'PGRST000', message: 'x' } : null);
        await expect(eamReach(ORG, KAEL)).rejects.toBeInstanceOf(EamReadUnavailable);
    });

    it('the merge target is the live thread a send now would update; the last hour is counted', async () => {
        const sent = await sendEam(ORG, KAEL, { body: 'Break off and RTB. Rally at Olisar.', requestId: rid(1) });
        vi.setSystemTime(T0 + 3 * MIN);
        const r = await eamReach(ORG, { id: 14, name: 'Ada' });
        expect(r.live).toEqual({ eamId: sent.eamId, sentAt: new Date(T0).toISOString(), sender: { id: 1, name: 'Kael' }, headline: 'Break off and RTB.', recipients: RECIPIENTS.length });
        expect(r.sentLastHour).toBe(1);
        vi.setSystemTime(T0 + 11 * MIN);
        expect((await eamReach(ORG, KAEL)).live).toBeNull();
    });

    it('the org\'s live messages a stand-down may name, whoever holds a row on them: not stood down, inside the live window, newest first', async () => {
        const first = await sendEam(ORG, KAEL, { body: 'Break off and RTB. Rally at Olisar.', requestId: rid(1) });
        vi.setSystemTime(T0 + 11 * MIN);
        const second = await sendEam(ORG, KAEL, { body: 'Hostile contact at the gate.', requestId: rid(2) });
        vi.setSystemTime(T0 + 22 * MIN);
        const third = await sendEam(ORG, KAEL, { body: 'Medical, all hands.', requestId: rid(3) });
        await standDownEam(ORG, KAEL, { eamId: third.eamId, requestId: rid(4) });
        // Another org's live message is never listed.
        h.db.tables.users.push({ id: 41, organization_id: OTHER_ORG, role_id: 21, name: 'Theirs', display_name: null, deleted_at: null, timezone: null, date_format: null });
        const theirs = await sendEam(OTHER_ORG, { id: 30, name: 'Other' }, { body: 'Their own emergency.', requestId: rid(9) });
        expect(theirs.merged).toBe(false);
        // Ada asks: she holds the sender permission whether or not she holds a row on any of them.
        const r = await eamReach(ORG, { id: 14, name: 'Ada' });
        expect(r.standDown).toEqual([
            { eamId: second.eamId, sentAt: new Date(T0 + 11 * MIN).toISOString(), updatedAt: new Date(T0 + 11 * MIN).toISOString(), headline: 'Hostile contact at the gate.', recipients: RECIPIENTS.length, reach: { kind: 'org' } },
            { eamId: first.eamId, sentAt: new Date(T0).toISOString(), updatedAt: new Date(T0).toISOString(), headline: 'Break off and RTB.', recipients: RECIPIENTS.length, reach: { kind: 'org' } },
        ]);
        // Past three hours after its last line, it is no longer one.
        vi.setSystemTime(T0 + 11 * MIN + 3 * 3_600_000 + 1_000);
        expect((await eamReach(ORG, KAEL)).standDown).toEqual([]);
    });

    it('the send and stand-down actions hand the org\'s link base to the post: "Open in MyRSI" goes to the message', async () => {
        const payload = { organizationId: ORG, userId: 1, user: { id: 1, name: 'Kael' } };
        const sent = await eamActions['broadcast:eam']({ ...payload, body: 'Break off and RTB.', requestId: rid(1) });
        const head = (h.x.discordSends[0].payload.embeds as Array<Record<string, unknown>>)[0];
        expect(head.url).toBe(`https://owls.myrsi.org/?eam=${sent.eamId}`);
        await eamActions['broadcast:eam_stand_down']({ ...payload, eamId: sent.eamId, requestId: rid(2) });
        const follow = (h.x.discordSends[1].payload.embeds as Array<Record<string, unknown>>)[0];
        expect(follow.url).toBe(`https://owls.myrsi.org/?eam=${sent.eamId}`);
    });

    it('the action allows 20 a minute per member, then refuses in words', async () => {
        const payload = { organizationId: ORG, userId: 1, user: { id: 1, name: 'Kael' } };
        for (let i = 0; i < 20; i++) await eamActions['broadcast:eam_reach'](payload);
        const err = await eamActions['broadcast:eam_reach'](payload).catch((e) => e);
        expect(err).toBeInstanceOf(RenderableDenial);
        expect(err).toMatchObject({ httpStatus: 429, clientCode: 'EAM_REACH_RATE_LIMITED', message: EAM_WORDS.reachLimited });
        // Another member has their own allowance.
        await expect(eamActions['broadcast:eam_reach']({ ...payload, userId: 14, user: { id: 14, name: 'Ada' } })).resolves.toMatchObject({ recipients: expect.any(Number) });
    });
});

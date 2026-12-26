// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { EamFakeDb } from './fixtures/eamDb';
import type { Harness } from './fixtures/eamHarness';

// =============================================================================
// What the status page reads of the emergency message's own reads (lib/db/eam.ts), on the EAM fake.
//   - eamNetStatus: our nets live, not set up, or unreadable WITH when this process last read them live; a restart forgets it
//     (null: the page then says it cannot say since when, never a made-up time);
//   - the frozen time is the board's: the comms board's own live read (lib/radio.ts readLiveKitRooms) writes the same memory;
//   - eamStatusFacts: the push keys, the Discord route as Discord answers the bot (refused or failed: could not check; the channel
//     gone from a good listing: gone), and the whole audience's no-push-no-net count (nobody left out as a sender: p_sender 0),
//     null, never 0, while our nets are unreadable or the count fails.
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
    return { ...actual, listGuildChannels: async () => h.x.guildChannels };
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

const { eamNetStatus, eamStatusFacts, _resetEamNetCache, eamAudienceRoles, EamAudienceUnavailable } = await import('../lib/db/eam');
const { capabilityStatusOf } = await import('../lib/capabilityStatus');
const { readLiveKitRooms } = await import('../lib/radio');
const { noteLiveKitLive, liveKitLastLiveAt } = await import('../lib/liveKitLastLive');
const { DISCORD_BOT_NOT_CONFIGURED_MESSAGE } = await import('../lib/discordConfigKeys');
const { freshHarness, seedOrg } = await import('./fixtures/eamHarness');
const { ORG } = await import('./fixtures/eamDb');
const { cache } = await import('../lib/cache');

const T0 = Date.parse('2026-11-21T19:48:00.000Z');
const LIVEKIT = { state: 'configured', url: 'wss://lk.example.com', apiKey: 'k', apiSecret: 's' };
const VAPID = { pub: process.env.VAPID_PUBLIC_KEY, priv: process.env.VAPID_PRIVATE_KEY };

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
    h.db.reset();
    h.x = freshHarness(h.db);
    cache.clear();
    _resetEamNetCache();
    seedOrg(h.db, T0);
    process.env.VAPID_PUBLIC_KEY = 'pub';
    process.env.VAPID_PRIVATE_KEY = 'priv';
    h.noToken = false;
});
afterEach(() => {
    vi.useRealTimers();
    process.env.VAPID_PUBLIC_KEY = VAPID.pub;
    process.env.VAPID_PRIVATE_KEY = VAPID.priv;
});

describe('eamNetStatus', () => {
    it('not set up, live, then unreadable carrying when this process last read the nets live', async () => {
        expect(await eamNetStatus(ORG)).toEqual({ state: 'not_configured' });
        h.x.carrier = LIVEKIT;
        h.x.rooms = [{ name: 'radio-dispatch', numParticipants: 1 }];
        h.x.participants = { 'radio-dispatch': [{ identity: '5' }] };
        vi.setSystemTime(T0 + 16_000);
        expect(await eamNetStatus(ORG)).toEqual({ state: 'live', complete: true });
        h.x.rooms = new Error('connect ECONNREFUSED');
        vi.setSystemTime(T0 + 40_000);
        expect(await eamNetStatus(ORG)).toEqual({ state: 'unavailable', lastLiveAt: new Date(T0 + 16_000).toISOString() });
    });

    it('after a restart nothing is remembered: unreadable says null, never a guessed time', async () => {
        h.x.carrier = LIVEKIT;
        h.x.rooms = [{ name: 'radio-dispatch', numParticipants: 1 }];
        h.x.participants = { 'radio-dispatch': [{ identity: '5' }] };
        await eamNetStatus(ORG);
        _resetEamNetCache();
        h.x.rooms = new Error('connect ECONNREFUSED');
        expect(await eamNetStatus(ORG)).toEqual({ state: 'unavailable', lastLiveAt: null });
    });

    it('refuses no org before anything is read', async () => {
        await expect(eamNetStatus('')).rejects.toThrow(/organizationId is required/);
    });

    it('the frozen time is the board\'s last live read, not the composer\'s', async () => {
        h.x.carrier = LIVEKIT;
        h.x.rooms = [{ name: 'radio-dispatch', numParticipants: 1 }];
        h.x.participants = { 'radio-dispatch': [{ identity: '5' }] };
        await eamNetStatus(ORG); // the composer at
        vi.setSystemTime(T0 + 5 * 3_600_000);
        const board = await readLiveKitRooms(ORG); // the board, still polling live five hours on
        expect(board).toMatchObject({ configured: true, source: 'live' });
        h.x.rooms = new Error('connect ECONNREFUSED');
        vi.setSystemTime(T0 + 6 * 3_600_000);
        expect(await eamNetStatus(ORG)).toEqual({ state: 'unavailable', lastLiveAt: new Date(T0 + 5 * 3_600_000).toISOString() });
    });

    it('an older read landing late never moves the time back', () => {
        noteLiveKitLive(ORG, new Date(T0 + 60_000).toISOString());
        noteLiveKitLive(ORG, new Date(T0).toISOString());
        expect(liveKitLastLiveAt(ORG)).toBe(new Date(T0 + 60_000).toISOString());
    });
});

describe('eamStatusFacts', () => {
    it('the push keys, the route and the whole audience\'s count, nobody left out as a sender', async () => {
        const f = await eamStatusFacts(ORG);
        expect(f.pushConfigured).toBe(true);
        expect(f.route).toBe('set');
        expect(f.audience).toBe('read');
        expect(typeof f.unreachable).toBe('number');
        const call = h.db.rpcCalls.find((c) => c.fn === 'eam_reach_counts')!;
        expect(call.args.p_sender).toBe(0);
        expect(call.args).not.toHaveProperty('p_wing');
        delete process.env.VAPID_PRIVATE_KEY;
        h.x.guildChannels = { channels: [], error: DISCORD_BOT_NOT_CONFIGURED_MESSAGE, guildId: null, guildName: null };
        h.noToken = true;
        cache.clear();
        const g = await eamStatusFacts(ORG);
        expect(g).toMatchObject({ pushConfigured: false, route: 'no_bot' });
    });

    it('a bot token with no server bound posts on the token alone: could not check, never "your bot isn\'t set up"', async () => {
        h.x.guildChannels = { channels: [], error: DISCORD_BOT_NOT_CONFIGURED_MESSAGE, guildId: null, guildName: null };
        expect((await eamStatusFacts(ORG)).route).toBe('unread');
    });

    it('our nets read only in part: no count, never a member on an unread net counted as unreachable', async () => {
        h.x.carrier = LIVEKIT;
        h.x.rooms = [{ name: 'radio-dispatch', numParticipants: 1 }, { name: 'radio-ops', numParticipants: 2 }];
        h.x.participants = { 'radio-dispatch': [{ identity: '5' }], 'radio-ops': new Error('timeout') };
        const f = await eamStatusFacts(ORG);
        expect(f.unreachable).toBeNull();
        expect(f.audience).toBe('read');
        expect(h.db.rpcCalls.some((c) => c.fn === 'eam_reach_counts')).toBe(false);
        h.x.participants = { 'radio-dispatch': [{ identity: '5' }], 'radio-ops': [{ identity: '6' }] };
        _resetEamNetCache();
        expect(typeof (await eamStatusFacts(ORG)).unreachable).toBe('number');
    });

    it('Discord refusing or failing the bot\'s listing is could not check, never "set"; the channel gone from a good listing is gone', async () => {
        const cases: Array<[Harness['guildChannels'], string]> = [
            [{ channels: [], error: 'Discord bot token is invalid or has expired.', guildId: 'g', guildName: null }, 'unread'],
            [{ channels: [], error: 'Discord bot lacks the View Channels permission.', guildId: 'g', guildName: null }, 'unread'],
            [{ channels: [], error: 'Discord API returned HTTP 503.', guildId: 'g', guildName: null }, 'unread'],
            [{ channels: [{ id: '999999999999999999', name: 'other', type: 0, parentId: null, position: 1 }], guildId: 'g', guildName: 'G' }, 'gone'],
        ];
        for (const [listed, route] of cases) {
            h.x.guildChannels = listed;
            cache.clear();
            _resetEamNetCache();
            expect((await eamStatusFacts(ORG)).route, JSON.stringify(listed)).toBe(route);
        }
    });

    it('our nets unreadable: the count is null, never everyone on a net counted as unreachable', async () => {
        h.x.carrier = LIVEKIT;
        h.x.rooms = new Error('connect ECONNREFUSED');
        const f = await eamStatusFacts(ORG);
        expect(f.unreachable).toBeNull();
        expect(h.db.rpcCalls.some((c) => c.fn === 'eam_reach_counts')).toBe(false);
    });

    it('a failed count is null, never 0', async () => {
        h.db.failRpc = (fn: string) => (fn === 'eam_reach_counts' ? { code: '57014', message: 'canceling statement due to statement timeout' } : null);
        const f = await eamStatusFacts(ORG);
        expect(f.unreachable).toBeNull();
        expect(f.audience).toBe('read');
    });

    it('the audience the send needs unread: audience unread, so Emergency messages COULD NOT CHECK while a send now is refused', async () => {
        h.db.fail = (call) => (call.verb === 'select' && call.table === 'role_permissions' ? { code: '57014', message: 'canceling statement due to statement timeout' } : null);
        const f = await eamStatusFacts(ORG);
        expect(f).toEqual({ pushConfigured: true, route: 'set', audience: 'unread', unreachable: null });
        await expect(eamAudienceRoles(ORG)).rejects.toBeInstanceOf(EamAudienceUnavailable);
        const facts = {
            checkedAt: new Date(T0).toISOString(),
            livekit: { state: 'live', complete: true } as const,
            discord: { state: 'read', on: false, seen: false, heartbeatAt: null, nets: 0 } as const,
            starComms: { state: 'read', nets: 0 } as const,
            eam: f,
            database: { down: false, since: null },
            notices: [],
        };
        const member = capabilityStatusOf(facts, { sender: false, admin: false }).rows.find((r) => r.key === 'eam')!;
        expect(member.state).toBe('unchecked');
        expect(member.lines.map((l) => l.kind)).toEqual(['eam_audience_unread']);
        const sender = capabilityStatusOf(facts, { sender: true, admin: false }).rows.find((r) => r.key === 'eam')!;
        expect(sender.lines.map((l) => l.kind)).toEqual(['eam_audience_unread', 'eam_uncounted']);
    });
});

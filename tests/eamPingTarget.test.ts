// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { EamFakeDb } from './fixtures/eamDb';
import type { Harness } from './fixtures/eamHarness';

// =============================================================================
// EAM ping target — chosen per send
// =============================================================================
// The ping is picked in the composer rather than configured once. That puts a value on the RPC
// PAYLOAD, and the dispatcher forces actor identity and organizationId but NOT arbitrary target
// values; shape-check it, then assert it belongs to THIS org before it reaches Discord mention
// markup, and before anything of the send is written.
//
// The other load-bearing case is ABSENCE. A client that predates the picker sends no field at all,
// and must keep the old behaviour (@here plus any configured role). 'none' is a deliberate choice and
// is NOT the same thing.

const h = vi.hoisted(() => ({ db: null as unknown as EamFakeDb, x: null as unknown as Harness }));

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
        sendDiscordChannelMessage: async (channelId: string, payload: Record<string, unknown>) => { h.x.discordSends.push({ channelId, payload }); return h.x.discordSend(channelId, payload); },
        editDiscordChannelMessage: async () => ({ ok: true }),
        listGuildChannels: async () => h.x.guildChannels,
    };
});
vi.mock('../lib/secrets.js', async () => (await import('./helpers/secretsMock')).withOrgSecrets({ getOrgSecret: async (_o: string, key: string) => h.x.secrets[key] ?? null }));

const { sendEam } = await import('../lib/db/eam');
const { SecurityDenial } = await import('../lib/errors');
const { freshHarness, seedOrg, rid, DISCORD_CHANNEL } = await import('./fixtures/eamHarness');
const { ORG } = await import('./fixtures/eamDb');
const { cache } = await import('../lib/cache');

const T0 = Date.parse('2026-10-02T20:14:00.000Z');
const OWN_ROLE = '200000000000000001';
const FOREIGN_ROLE = '200000000000000002';
let n = 0;

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    // Each send its own thread: eleven minutes apart, past the merge window.
    vi.setSystemTime(T0 + (n += 11) * 60_000);
    h.db.reset();
    h.x = freshHarness(h.db);
    cache.clear();
    seedOrg(h.db, T0);
});
afterEach(() => { vi.useRealTimers(); });

const send = (pingTarget?: unknown) => sendEam(ORG, { id: 1, name: 'Kael' }, { body: 'TEST', requestId: rid(1), ...(pingTarget === undefined ? {} : { pingTarget }) });
const mention = () => h.x.discordSends[0]?.payload as { content?: string; allowed_mentions?: unknown; embeds?: unknown } | undefined;
const setDiscord = (value: Record<string, unknown>) => {
    h.db.tables.settings = h.db.tables.settings.filter((s) => s.key !== 'discordConfig');
    h.db.tables.settings.push({ organization_id: ORG, key: 'discordConfig', value });
};

describe('the sender picks the ping', () => {
    it('@here', async () => {
        await send('here');
        expect(mention()?.content).toBe('@here');
        expect(mention()?.allowed_mentions).toEqual({ parse: ['everyone'] });
    });

    it('@everyone', async () => {
        await send('everyone');
        expect(mention()?.content).toBe('@everyone');
        expect(mention()?.allowed_mentions).toEqual({ parse: ['everyone'] });
    });

    it('a role from this org', async () => {
        await send(OWN_ROLE);
        expect(mention()?.content).toBe(`<@&${OWN_ROLE}>`);
        expect(mention()?.allowed_mentions).toEqual({ parse: [], roles: [OWN_ROLE] });
    });

    it('no ping at all — still posts the embed', async () => {
        await send('none');
        expect(mention()?.content ?? '').toBe('');
        expect(mention()?.allowed_mentions).toBeUndefined();
        expect(mention()?.embeds).toBeDefined();
    });
});

describe('the role id is a client-supplied FK and is treated as one', () => {
    it('refuses a role belonging to another organisation, before anything is written', async () => {
        await expect(send(FOREIGN_ROLE)).rejects.toBeInstanceOf(SecurityDenial);
        expect(h.x.discordSends).toHaveLength(0);
        expect(h.db.rpcCalls).toEqual([]);
        expect(h.x.notified).toEqual([]);
    });

    it('refuses a role that does not exist at all', async () => {
        await expect(send('200000000000000009')).rejects.toBeInstanceOf(SecurityDenial);
    });

    it('refuses anything that is not a snowflake before it can reach mention markup', async () => {
        for (const bad of ['@everyone', 'everyone ', '<@&123>', 'abc', '12']) {
            await expect(send(bad), bad).rejects.toThrow(/Invalid Discord ID for pingTarget/);
        }
        expect(h.x.discordSends).toHaveLength(0);
        expect(h.db.rpcCalls).toEqual([]);
    });

    it('carries no role id in the denial message', async () => {
        await expect(send(FOREIGN_ROLE)).rejects.toThrow(/not available to your organization/);
    });

    it('a role lookup that FAILS degrades to no ping and the message still goes', async () => {
        h.db.fail = (c) => (c.table === 'synced_discord_roles' ? { code: 'PGRST000', message: 'down' } : null);
        const out = await send(OWN_ROLE);
        expect(out.discord).toBe('posted');
        expect(mention()?.content ?? '').toBe('');
    });
});

describe('absence is not the same as "none"', () => {
    it('an old client with no field keeps the previous behaviour', async () => {
        setDiscord({ eamChannelId: DISCORD_CHANNEL, eamPingRoleId: OWN_ROLE });
        await send();
        expect(mention()?.content).toBe(`@here <@&${OWN_ROLE}>`);
    });

    it('an old client with no configured role still gets @here', async () => {
        await send();
        expect(mention()?.content).toBe('@here');
    });

    it('an explicit "none" overrides a configured role', async () => {
        setDiscord({ eamChannelId: DISCORD_CHANNEL, eamPingRoleId: OWN_ROLE });
        await send('none');
        expect(mention()?.content ?? '').toBe('');
    });
});

describe('the EAM rides the notification spine as the org voice', () => {
    it('every send carries voice org and category emergency, whatever the ping, in this org only', async () => {
        for (const ping of ['here', 'everyone', OWN_ROLE, 'none', undefined]) {
            h.db.reset();
            h.x = freshHarness(h.db);
            cache.clear();
            seedOrg(h.db, T0);
            vi.setSystemTime(T0 + (n += 11) * 60_000);
            await send(ping);
            expect(h.x.notified.length, String(ping)).toBeGreaterThan(0);
            for (const { input } of h.x.notified) {
                expect(input.voice, String(ping)).toBe('org');
                expect(input.category, String(ping)).toBe('emergency');
                expect(input.organizationId).toBe(ORG);
            }
        }
    });

    it('a refused ping sends nothing to the spine either', async () => {
        await expect(send(FOREIGN_ROLE)).rejects.toBeInstanceOf(SecurityDenial);
        expect(h.x.notified).toEqual([]);
    });
});

describe('the message still sends when Discord is not configured', () => {
    it('no channel means no post, not a failed send', async () => {
        h.db.tables.settings = h.db.tables.settings.filter((s) => s.key !== 'discordConfig');
        await expect(send('everyone')).resolves.toMatchObject({ discord: 'not_set' });
        expect(h.x.discordSends).toHaveLength(0);
    });
});

// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { EamFakeDb } from './fixtures/eamDb';
import type { Harness } from './fixtures/eamHarness';

// =============================================================================
//   - the head's post carries the two drawn buttons and a seeded ✅ ONLY while the org's bot is on; off, or the bot state unread, the
//     post is today's (no buttons, no reaction);
//   - the button names the revision the post shows: an update's edit redraws it at the new revision, a stand-down's edit takes the buttons off;
//   - pressing it runs broadcast:eam_ack through the dispatcher for the presser alone, answered privately: "Acknowledged.", the app's own
//     words for a refusal (not theirs, gone), the one sentence for a custom_id that is not one, and no read of its own.
// =============================================================================

const h = vi.hoisted(() => ({ db: null as unknown as EamFakeDb, x: null as unknown as Harness, seeded: [] as Array<{ channelId: string; messageId: string; emojis: string[] }> }));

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
            return h.x.discordSend(channelId, payload);
        },
        editDiscordChannelMessage: async (channelId: string, messageId: string, payload: Record<string, unknown>) => {
            h.x.discordEdits.push({ channelId, messageId, payload });
            return h.x.discordEdit();
        },
        addMessageReactions: async (channelId: string, messageId: string, emojis: string[]) => { h.seeded.push({ channelId, messageId, emojis }); },
        listGuildChannels: async () => h.x.guildChannels,
    };
});
vi.mock('../lib/secrets.js', async () => (await import('./helpers/secretsMock')).withOrgSecrets({ getOrgSecret: async (_o: string, key: string) => h.x.secrets[key] ?? null }));

const { sendEam, standDownEam, ackEam, eamAckCustomId } = await import('../lib/db/eam');
const { freshHarness, seedOrg, heads, recipientsOf, rid, DISCORD_CHANNEL, DISCORD_MESSAGE } = await import('./fixtures/eamHarness');
const { ORG } = await import('./fixtures/eamDb');
const { cache } = await import('../lib/cache');
const { BOT_COMPONENTS } = await import('../lib/commsBot/commands');
const { BOT_REFUSAL, BOT_EAM_ACKED } = await import('../lib/commsBot/words');

const T0 = Date.parse('2026-10-02T20:14:00.000Z');
const MIN = 60_000;
const KAEL = { id: 1, name: 'Kael' };
const ADA = { id: 14, name: 'Ada' };

const botLink = (enabled: boolean) => { h.db.tables.comms_discord_links = [{ organization_id: ORG, enabled }]; };

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
    h.db.reset();
    h.x = freshHarness(h.db);
    h.seeded.length = 0;
    cache.clear();
    seedOrg(h.db, T0);
});
afterEach(() => { vi.useRealTimers(); });

type Row = { type: number; components: Array<Record<string, unknown>> };
const componentsOf = (payload: Record<string, unknown>): Row[] | undefined => payload.components as Row[] | undefined;

describe('the head post: the buttons and the seeded ✅ ride only while the bot is on', () => {
    it('on: ✅ Acknowledge at revision 1, Open in MyRSI to the card\'s own link, and the ✅ seeded on the message', async () => {
        botLink(true);
        const out = await sendEam(ORG, KAEL, { body: 'Break off and RTB.', pingTarget: 'here', requestId: rid(1) });
        const [send] = h.x.discordSends;
        const rows = componentsOf(send.payload);
        expect(rows).toHaveLength(1);
        const [ack, open] = rows![0].components;
        expect(ack).toEqual({ type: 2, style: 2, label: 'Acknowledge', emoji: { name: '✅' }, custom_id: eamAckCustomId(String(out.eamId), 1) });
        const cardUrl = (send.payload.embeds as Array<{ url?: string }>)[0].url;
        if (cardUrl) expect(open).toEqual({ type: 2, style: 5, label: 'Open in MyRSI', url: cardUrl });
        expect(h.seeded).toEqual([{ channelId: DISCORD_CHANNEL, messageId: DISCORD_MESSAGE, emojis: ['✅'] }]);
    });

    it('off, never turned on, or a bot state that could not be read: the post is today\'s, with no button and no reaction', async () => {
        for (const setup of [() => botLink(false), () => { h.db.tables.comms_discord_links = []; }]) {
            h.db.reset(); h.x = freshHarness(h.db); h.seeded.length = 0; cache.clear(); seedOrg(h.db, T0);
            setup();
            await sendEam(ORG, KAEL, { body: 'Break off and RTB.', pingTarget: 'here', requestId: rid(1) });
            expect(componentsOf(h.x.discordSends[0].payload)).toBeUndefined();
            expect(h.seeded).toEqual([]);
        }
        h.db.reset(); h.x = freshHarness(h.db); h.seeded.length = 0; cache.clear(); seedOrg(h.db, T0);
        h.db.fail = (c) => (c.table === 'comms_discord_links' ? { code: 'XX000', message: 'boom' } : null);
        await sendEam(ORG, KAEL, { body: 'Break off and RTB.', pingTarget: 'here', requestId: rid(1) });
        expect(componentsOf(h.x.discordSends[0].payload)).toBeUndefined();
        expect(h.seeded).toEqual([]);
    });
});

describe('an edit draws the buttons again: the update\'s revision, none once stood down', () => {
    it('an update moves the button to revision 2; the stand-down takes both buttons off', async () => {
        botLink(true);
        const out = await sendEam(ORG, KAEL, { body: 'Break off and RTB.', pingTarget: 'here', requestId: rid(1) });
        const id = String(out.eamId);
        vi.setSystemTime(T0 + 2 * MIN);
        await sendEam(ORG, KAEL, { body: 'Hold at the station instead.', pingTarget: 'here', requestId: rid(2) });
        const update = h.x.discordEdits.at(-1)!;
        expect(componentsOf(update.payload)?.[0].components[0].custom_id).toBe(eamAckCustomId(id, 2));
        vi.setSystemTime(T0 + 4 * MIN);
        await standDownEam(ORG, ADA, { eamId: id, requestId: rid(3) });
        const down = h.x.discordEdits.find((e) => (e.payload.embeds as Array<{ title?: string }>)[0].title?.includes('STOOD DOWN'));
        expect(down).toBeDefined();
        expect(componentsOf(down!.payload)).toEqual([]);
    });
});

describe('the press: broadcast:eam_ack for the presser alone, answered privately', () => {
    /** A call whose dispatch runs the real handler for `userId`, the way dispatchAsMember answers: a refusal is its status and words. */
    function callFor(userId: number, customId: string) {
        const sent: Array<{ action: string; payload: Record<string, unknown> }> = [];
        const call = {
            organizationId: ORG,
            interaction: { id: '1', type: 3, application_id: '1', token: 't', data: { custom_id: customId } },
            member: { id: userId },
            viewer: { id: userId, permissions: [] },
            dispatch: async (action: string, payload: Record<string, unknown>) => {
                sent.push({ action, payload });
                try {
                    return { status: 200, body: { data: await ackEam(ORG, userId, payload) } };
                } catch (e) {
                    return { status: 404, body: { message: (e as Error).message } };
                }
            },
            assertReadable: async () => null,
            spendThrottle: () => true,
        };
        return { call: call as never, sent };
    }

    it('a recipient: "Acknowledged.", their own row at the button\'s revision, nobody else\'s', async () => {
        botLink(true);
        const out = await sendEam(ORG, KAEL, { body: 'Break off and RTB.', pingTarget: 'here', requestId: rid(1) });
        const id = String(out.eamId);
        const { call, sent } = callFor(5, eamAckCustomId(id, 1));
        const reply = await BOT_COMPONENTS.eam_ack.run(call);
        expect(reply.content).toBe(BOT_EAM_ACKED);
        expect(sent).toEqual([{ action: 'broadcast:eam_ack', payload: { eamId: id, rev: 1 } }]);
        const acked = recipientsOf(h.db, id).filter((r) => r.acked_rev !== null).map((r) => [r.user_id, r.acked_rev]);
        expect(acked).toEqual([[1, 1], [5, 1]]);
    });

    it('not a recipient: the app\'s own words, and no row moves', async () => {
        botLink(true);
        const out = await sendEam(ORG, KAEL, { body: 'Break off and RTB.', pingTarget: 'here', requestId: rid(1) });
        const id = String(out.eamId);
        const before = JSON.stringify(recipientsOf(h.db, id));
        const { call } = callFor(99, eamAckCustomId(id, 1));
        const reply = await BOT_COMPONENTS.eam_ack.run(call);
        expect(reply.content).toBe('That message is no longer available.');
        expect(JSON.stringify(recipientsOf(h.db, id))).toBe(before);
    });

    it('a custom_id that is not one is the one sentence, and nothing is dispatched', async () => {
        for (const bad of ['eam_ack:nope:1', `eam_ack:${heads(h.db)[0]?.id ?? 'e0000000-0000-4000-8000-000000000001'}:0`, 'eam_ack:e0000000-0000-4000-8000-000000000001', 'eam_ack:e0000000-0000-4000-8000-000000000001:1:2']) {
            const { call, sent } = callFor(5, bad);
            const reply = await BOT_COMPONENTS.eam_ack.run(call);
            expect(reply.content).toBe(BOT_REFUSAL);
            expect(sent).toEqual([]);
        }
    });
});

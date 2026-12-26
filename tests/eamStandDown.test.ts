// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { EamFakeDb } from './fixtures/eamDb';
import type { Harness } from './fixtures/eamHarness';

// =============================================================================
// Standing an emergency message down (lib/db/eam.ts standDownEam).
//   - its own action, never inferred from text; the thread asserted in the org BEFORE anything is
//     written (a sender's write: a foreign or missing id is a SecurityDenial);
//   - it RINGS ("reaches everyone the first one did"): the frozen recipients minus the one
//     standing it down — never a member added since, never one made a Client since.
//   - the push: "{Org} · Stood down" / "{Actor} stood down the {HH:MM} message.", the time in each
//     reader's own zone; the bell row names the actor and keeps the rest in the app;
//   - refused in words once the thread is no longer live, or already stood down (one winner); a retry
//     with its request id replays and rings nothing; the default words are the template's;
//   - Discord: the original edited, then ONE follow-up post carrying the head's mention.
// =============================================================================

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
        sendDiscordChannelMessage: async (channelId: string, payload: Record<string, unknown>) => {
            h.x.discordSends.push({ channelId, payload });
            return h.x.discordSend(channelId, payload);
        },
        editDiscordChannelMessage: async (channelId: string, messageId: string, payload: Record<string, unknown>) => {
            h.x.discordEdits.push({ channelId, messageId, payload });
            return h.x.discordEdit();
        },
        listGuildChannels: async () => h.x.guildChannels,
    };
});
vi.mock('../lib/secrets.js', async () => (await import('./helpers/secretsMock')).withOrgSecrets({ getOrgSecret: async (_o: string, key: string) => h.x.secrets[key] ?? null }));

const { sendEam, standDownEam, EamInputError, EAM_WORDS } = await import('../lib/db/eam');
const { SecurityDenial, RenderableDenial } = await import('../lib/errors');
const { freshHarness, seedOrg, RECIPIENTS, heads, recipientsOf, emitted, rid, DISCORD_CHANNEL, DISCORD_MESSAGE } = await import('./fixtures/eamHarness');
const { ORG, OTHER_ORG, member } = await import('./fixtures/eamDb');
const { eamPushTag, eamAddress, EAM_LIVE_MS } = await import('../lib/eam');
const { cache } = await import('../lib/cache');

const T0 = Date.parse('2026-10-02T20:14:00.000Z');
const MIN = 60_000;
const KAEL = { id: 1, name: 'Kael' };
const ADA = { id: 14, name: 'Ada' };

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
    h.db.reset();
    h.x = freshHarness(h.db);
    cache.clear();
    seedOrg(h.db, T0);
});
afterEach(() => { vi.useRealTimers(); });

async function thread(): Promise<string> {
    const out = await sendEam(ORG, KAEL, { body: 'Break off and RTB.', pingTarget: 'here', requestId: rid(1) });
    h.x.notified.length = 0;
    h.x.discordSends.length = 0;
    return String(out.eamId);
}

describe('the thread is asserted before anything is written', () => {
    it('another org\'s thread, or none, is a SecurityDenial and nothing moves', async () => {
        const id = await thread();
        // The same id, asked for from another org.
        await expect(standDownEam(OTHER_ORG, { id: 30, name: 'Other' }, { eamId: id, requestId: rid(2) })).rejects.toBeInstanceOf(SecurityDenial);
        await expect(standDownEam(ORG, ADA, { eamId: 'e0000000-0000-4000-8000-0000000000ff', requestId: rid(3) })).rejects.toBeInstanceOf(SecurityDenial);
        expect(h.db.rpcCalls.filter((c) => c.fn === 'eam_stand_down')).toEqual([]);
        expect(heads(h.db)[0].stood_down_at).toBeNull();
        expect(h.x.notified).toEqual([]);
    });

    it('a malformed id or message is refused in words before any read', async () => {
        await thread();
        const reads = h.db.calls.length;
        await expect(standDownEam(ORG, ADA, { eamId: 'nope', requestId: rid(2) })).rejects.toBeInstanceOf(EamInputError);
        await expect(standDownEam(ORG, ADA, { eamId: heads(h.db)[0].id, body: 'x'.repeat(141), requestId: rid(2) })).rejects.toBeInstanceOf(EamInputError);
        expect(h.db.calls.length).toBe(reads);
    });
});

describe('it rings everyone the first one did', () => {
    it('the frozen recipients minus the one standing it down: not a member added since, not one made a Client since', async () => {
        const id = await thread();
        h.db.tables.users.push(member(40, 12, 'Newcomer'));                    // joined after the send
        for (const u of h.db.tables.users) if (u.id === 3) u.role_id = 11;     // made a Client since
        vi.setSystemTime(T0 + 4 * MIN);
        const out = await standDownEam(ORG, ADA, { eamId: id, requestId: rid(2) });
        const told = h.x.notified.flatMap((c) => (c.input.to as { users: number[] }).users);
        const expected = [1, ...RECIPIENTS].filter((u) => u !== 14 && u !== 3);
        expect([...told].sort((a, b) => a - b)).toEqual(expected);
        expect(told).not.toContain(40);
        expect(out).toMatchObject({ eamId: id, rev: 2, replayed: false, recipients: expected.length });
    });

    it('rings in the org voice with the actor\'s words; the reader\'s own zone carries the time', async () => {
        const id = await thread();
        vi.setSystemTime(T0 + 5 * MIN);
        await standDownEam(ORG, ADA, { eamId: id, requestId: rid(2) });
        expect(h.x.notified.length).toBeGreaterThan(0);
        for (const { input } of h.x.notified) {
            expect(input).toMatchObject({
                kind: 'fyi', category: 'emergency', voice: 'org', source: 'eam', sourceId: id, type: 'eam',
                title: 'Emergency message stood down by Ada', body: 'Open it now.', link: eamAddress(id), excludeUserIds: [14],
            });
            const push = input.push as Exclude<typeof input.push, false | undefined> & { content: (p: unknown) => { title: string; body: string } };
            expect(push).toMatchObject({ tag: eamPushTag(id), renotify: true, requireInteraction: true, urgency: 'high', data: { type: 'eam', eamId: id } });
            expect(push.content({ userId: 2, timezone: 'UTC', dateFormat: 'de_24h' })).toEqual({ title: 'Night Owls · Stood down', body: 'Ada stood down the 20:14 message.' });
            expect(push.content({ userId: 2, timezone: 'Asia/Tokyo', dateFormat: 'de_24h' }).body).toBe('Ada stood down the 05:14 message.');
            // {HH:MM} is the EAM's own clock (lib/eam.ts eamClock), the band's and the takeover's: a
            // reader on a 12-hour preset (the app's default included) still reads 24-hour, never "08:14 pm".
            expect(push.content({ userId: 2, timezone: 'UTC', dateFormat: null }).body).toBe('Ada stood down the 20:14 message.');
            expect(push.content({ userId: 2, timezone: 'America/Chicago', dateFormat: 'us_12h' }).body).toBe('Ada stood down the 15:14 message.');
        }
    });

    it('signals { eamId, rev }; the actor is acknowledged at the stand-down, nobody else moves', async () => {
        const id = await thread();
        vi.setSystemTime(T0 + MIN);
        await standDownEam(ORG, ADA, { eamId: id, requestId: rid(2) });
        expect(emitted(h.db, 'eam_update').map((s) => s.payload)).toEqual([{ eamId: id, rev: 1 }, { eamId: id, rev: 2 }]);
        const acked = recipientsOf(h.db, id).filter((r) => r.acked_rev !== null).map((r) => [r.user_id, r.acked_rev]);
        expect(acked).toEqual([[1, 1], [14, 2]]);
        const head = heads(h.db)[0];
        expect(head).toMatchObject({ stood_down_by: 14, current_rev: 2 });
        const line = h.db.tables.eam_messages.find((m) => m.kind === 'stand_down');
        expect(line).toMatchObject({ head_id: id, rev: 2, sender_id: 14, body: 'Stand down.' });
    });

    it('edits the Discord post and adds ONE follow-up with the head\'s mention', async () => {
        const id = await thread();
        vi.setSystemTime(T0 + MIN);
        const out = await standDownEam(ORG, ADA, { eamId: id, body: 'Stand down. False alarm.', requestId: rid(2) });
        expect(out.discord).toBe('edited');
        expect(h.x.discordEdits).toHaveLength(1);
        const edit = h.x.discordEdits[0];
        expect(edit).toMatchObject({ channelId: DISCORD_CHANNEL, messageId: DISCORD_MESSAGE });
        const editEmbed = (edit.payload.embeds as Array<Record<string, unknown>>)[0];
        // The post keeps the words that were sent, greyed and marked stood down.
        expect(editEmbed).toMatchObject({ title: '🚨 EMERGENCY ACTION MESSAGE · STOOD DOWN', color: 0x6b7280 });
        expect(String(editEmbed.description)).toContain('Break off and RTB.');
        expect(((editEmbed).fields as Array<{ name: string; value: string }>).find((f) => f.name === 'Stood down by')?.value).toBe('Ada');
        expect((edit.payload.allowed_mentions as { parse: string[] }).parse).toEqual([]);
        expect(h.x.discordSends).toHaveLength(1);
        const follow = h.x.discordSends[0].payload;
        expect(follow.content).toBe('@here');
        const followCard = (follow.embeds as Array<Record<string, unknown>>)[0];
        expect(followCard).toMatchObject({ title: '✅ STAND DOWN', color: 0x16a34a, description: '```\nStand down. False alarm.\n```' });
        expect(((followCard).fields as Array<{ name: string; value: string }>).find((f) => f.name === 'Stood down by')?.value).toBe('Ada');
        expect(((followCard).fields as Array<{ name: string; value: string }>).find((f) => f.name === 'Stands down')?.value).toBe('Break off and RTB.');
        expect(follow.allowed_mentions).toEqual({ parse: ['everyone'] });
    });

    it('a stand-down that lands while the head is still fanning out still reaches Discord: the edit and ONE follow-up, after the post', async () => {
        // The head's Discord post is held on the wire (a slow Discord, or a big org's fan-out still running).
        const gate: { release: (() => void) | null; first: boolean } = { release: null, first: true };
        h.x.discordSend = async () => {
            if (gate.first) {
                gate.first = false;
                await new Promise<void>((resolve) => { gate.release = resolve; });
            }
            return { messageId: DISCORD_MESSAGE };
        };
        const sending = sendEam(ORG, KAEL, { body: 'Abort the operation. All wings RTB.', pingTarget: 'here', requestId: rid(1) });
        await vi.waitFor(() => expect(gate.release).not.toBeNull());
        const id = String(heads(h.db)[0].id);
        expect(heads(h.db)[0].discord_message_id ?? null).toBeNull();
        const standing = standDownEam(ORG, ADA, { eamId: id, body: 'Stand down. False alarm.', requestId: rid(2) });
        // The stand-down has rung its people; its Discord turn waits for the post.
        await vi.waitFor(() => expect(h.x.notified.some((c) => c.input.title === 'Emergency message stood down by Ada')).toBe(true));
        expect(h.x.discordEdits).toHaveLength(0);
        gate.release?.();
        const [sent, stood] = await Promise.all([sending, standing]);
        expect(sent.discord).toBe('posted');
        expect(stood.discord).toBe('edited');
        expect(h.x.discordEdits.length).toBeGreaterThanOrEqual(1);
        const last = h.x.discordEdits[h.x.discordEdits.length - 1];
        const lastCard = (last.payload.embeds as Array<Record<string, unknown>>)[0];
        expect(lastCard).toMatchObject({ title: '🚨 EMERGENCY ACTION MESSAGE · STOOD DOWN' });
        expect(String(lastCard.description)).toContain('Abort the operation. All wings RTB.');
        expect(((lastCard).fields as Array<{ name: string; value: string }>).find((f) => f.name === 'Stood down by')?.value).toBe('Ada');
        // The head's post, then exactly one follow-up.
        expect(h.x.discordSends.map((s) => String(s.payload.content))).toEqual(['@here', '@here']);
        expect(h.x.discordSends.map((s) => (s.payload.embeds as Array<Record<string, unknown>>)[0].title)).toEqual([
            '🚨 EMERGENCY ACTION MESSAGE',
            '✅ STAND DOWN',
        ]);
    });

    it('the stand-down\'s edit and follow-up carry "Open in MyRSI" to the message, from the org\'s link base', async () => {
        const id = await thread();
        vi.setSystemTime(T0 + MIN);
        await standDownEam(ORG, ADA, { eamId: id, body: 'Stand down. False alarm.', requestId: rid(2) }, Date.now(), { appUrl: async () => 'https://owls.myrsi.org' });
        const link = `https://owls.myrsi.org/?eam=${id}`;
        const edit = (h.x.discordEdits[0].payload.embeds as Array<Record<string, unknown>>)[0];
        expect(edit).toMatchObject({ url: link });
        expect(String(edit.description).endsWith(`\n[Open in MyRSI](${link})`)).toBe(true);
        const follow = (h.x.discordSends[0].payload.embeds as Array<Record<string, unknown>>)[0];
        expect(follow).toMatchObject({ url: link, description: '```\nStand down. False alarm.\n```\n' + `[Open in MyRSI](${link})` });
    });
});

describe('refusals and retries', () => {
    it('past the live window it is refused in words, and nothing is written or rung', async () => {
        const id = await thread();
        vi.setSystemTime(T0 + EAM_LIVE_MS + 1000);
        const err = await standDownEam(ORG, ADA, { eamId: id, requestId: rid(2) }).catch((e) => e);
        expect(err).toBeInstanceOf(RenderableDenial);
        expect(err).toMatchObject({ clientCode: 'EAM_NOT_LIVE', httpStatus: 409, message: EAM_WORDS.notLive });
        expect(h.db.tables.eam_messages.filter((m) => m.kind === 'stand_down')).toEqual([]);
        expect(h.x.notified).toEqual([]);
        expect(h.x.discordEdits).toEqual([]);
    });

    it('a second stand-down is refused: it was already stood down', async () => {
        const id = await thread();
        await standDownEam(ORG, ADA, { eamId: id, requestId: rid(2) });
        const rung = h.x.notified.length;
        const err = await standDownEam(ORG, KAEL, { eamId: id, requestId: rid(3) }).catch((e) => e);
        expect(err).toMatchObject({ clientCode: 'EAM_ALREADY_STOOD_DOWN', httpStatus: 409, message: EAM_WORDS.alreadyStoodDown });
        expect(h.x.notified.length).toBe(rung);
    });

    it('a retry with its request id replays and rings nothing again', async () => {
        const id = await thread();
        const first = await standDownEam(ORG, ADA, { eamId: id, requestId: rid(2) });
        const rung = h.x.notified.length;
        const again = await standDownEam(ORG, ADA, { eamId: id, requestId: rid(2) });
        expect(again).toMatchObject({ eamId: id, rev: first.rev, replayed: true });
        expect(h.x.notified.length).toBe(rung);
        expect(h.x.discordSends).toHaveLength(1);
    });

    it('throws without an org before touching anything', async () => {
        await expect(standDownEam('', ADA, { eamId: 'e0000000-0000-4000-8000-000000000001' })).rejects.toThrow(/organizationId is required/);
        expect(h.db.calls).toEqual([]);
    });
});

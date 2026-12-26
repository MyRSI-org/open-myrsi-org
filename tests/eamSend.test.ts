// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { EamFakeDb } from './fixtures/eamDb';
import type { Harness } from './fixtures/eamHarness';

// =============================================================================
// Sending an emergency action message (lib/db/eam.ts sendEam), the REAL module over the
// constraint-true fake (tests/fixtures/eamDb.ts: 013's CHECKs, keys and functions modelled), with
// notify(), Discord and the secret store at their module boundaries.
//   - everything the send is made of is checked before anything is read or written; nothing is
//     ever truncated;
//   - a new thread freezes its recipients from ROLE IDS: the receive set, the Client role out by
//     its id, departed and actively banned members out, other orgs out.
//   - the bell rows and pushes go 200 members a call, in the org voice, never to the sender, with
//     Kestrel's words (the push names the sender and carries the message; the row keeps it in the app);
//   - the signal is `{ eamId, rev }` and nothing else;
//   - Discord is posted with attribution, its outcome stored, and the head stamped fanned out;
//   - a replay rings nothing; a merge rings nothing and edits Discord; the merge window runs from the
//     FIRST send; a stood-down thread is never merged into; the in-flight guard;
//   - EA003 and an unreadable receive set leave nothing behind; no database text reaches a caller.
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

const { sendEam, standDownEam, eamAudienceRoles, EamInputError, EamAudienceUnavailable, EAM_WORDS, EAM_NOTIFY_CHUNK } = await import('../lib/db/eam');
const { SecurityDenial, RenderableDenial } = await import('../lib/errors');
const { freshHarness, seedOrg, RECIPIENTS, heads, recipientsOf, emitted, rid, DISCORD_CHANNEL, DISCORD_MESSAGE } = await import('./fixtures/eamHarness');
const { ORG, DB_SECRET_TEXT, member } = await import('./fixtures/eamDb');
const { EAM_BODY_REFUSALS, eamPushTag, eamAddress, EAM_PUSH_TTL_S, EAM_RECIPIENT_CAP } = await import('../lib/eam');
const { cache } = await import('../lib/cache');

const T0 = Date.parse('2026-10-02T20:14:00.000Z');
const MIN = 60_000;
const KAEL = { id: 1, name: 'Kael' };
const send = (body: unknown, over: Record<string, unknown> = {}) =>
    sendEam(ORG, KAEL, { body, pingTarget: 'here', requestId: rid(Number(over.n ?? 1)), ...over });

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
    h.db.reset();
    h.x = freshHarness(h.db);
    cache.clear();
    seedOrg(h.db, T0);
});
afterEach(() => { vi.useRealTimers(); });

/** Nothing about an EAM was read past the input checks, or written. */
function nothingWritten() {
    expect(h.db.rpcCalls).toEqual([]);
    expect(h.db.tables.eam_messages).toEqual([]);
    expect(h.db.tables.eam_recipients).toEqual([]);
    expect(h.x.notified).toEqual([]);
    expect(h.x.discordSends).toEqual([]);
    expect(emitted(h.db, 'eam_update')).toEqual([]);
}

describe('the input is checked before anything is read or written', () => {
    it('an empty, whitespace-only or non-string message is refused with its words', async () => {
        for (const bad of ['', '   \n\t ', undefined, null, 42]) {
            await expect(send(bad), String(bad)).rejects.toThrow(EAM_BODY_REFUSALS.empty);
        }
        await expect(send('')).rejects.toBeInstanceOf(EamInputError);
        expect(h.db.calls).toEqual([]);
        nothingWritten();
    });

    it('141 characters is refused, never cut to 140; 140 astral characters are fine', async () => {
        await expect(send('x'.repeat(141))).rejects.toThrow(EAM_BODY_REFUSALS.too_long);
        nothingWritten();
        const astral = '\u{1F6A8}'.repeat(140);
        const out = await send(astral);
        expect(out.merged).toBe(false);
        expect(heads(h.db)[0].body).toBe(astral);
    });

    it('a hidden control character is refused', async () => {
        await expect(send('Break off\u0007 now')).rejects.toThrow(EAM_BODY_REFUSALS.control);
        nothingWritten();
    });

    it('whitespace runs are collapsed and the ends trimmed — what is stored is what was meant', async () => {
        await send('  Break off   and\nRTB.  ');
        expect(heads(h.db)[0].body).toBe('Break off and RTB.');
    });

    it('an unknown template key is refused; a key the message no longer starts with is not recorded', async () => {
        await expect(send('Break off and RTB.', { templateKey: 'launch' })).rejects.toBeInstanceOf(EamInputError);
        nothingWritten();
        await send('Hold position at the gate.', { templateKey: 'rtb' });
        expect(heads(h.db)[0].template_key).toBeNull();
        expect(h.db.rpcCalls[0].args).not.toHaveProperty('p_template');
    });

    it('a template the message still starts with is recorded', async () => {
        await send('Regroup on me at Port Olisar.', { templateKey: 'regroup' });
        expect(heads(h.db)[0].template_key).toBe('regroup');
    });

    it('a Discord role of another org is a SecurityDenial before anything is written', async () => {
        await expect(send('Break off and RTB.', { pingTarget: '200000000000000002' })).rejects.toBeInstanceOf(SecurityDenial);
        nothingWritten();
    });

    it('a ping that is not a snowflake is refused with its words before anything is written', async () => {
        await expect(send('Break off and RTB.', { pingTarget: '<@&123>' })).rejects.toThrow(/Invalid Discord ID for pingTarget/);
        nothingWritten();
    });

    it('a malformed request id is refused; a missing one is minted (a stale tab)', async () => {
        await expect(sendEam(ORG, KAEL, { body: 'Break off and RTB.', requestId: 'not-a-uuid' })).rejects.toBeInstanceOf(EamInputError);
        nothingWritten();
        await sendEam(ORG, KAEL, { body: 'Break off and RTB.' });
        expect(String(h.db.rpcCalls[0].args.p_request)).toMatch(/^[0-9a-f-]{36}$/);
    });

    it('a 16.0 tab\'s `message` is read as `body`', async () => {
        await sendEam(ORG, KAEL, { message: 'Abort the operation.', requestId: rid(9) });
        expect(heads(h.db)[0].body).toBe('Abort the operation.');
    });

    it('a stale tab (only `message`, no request id) never merges: its new emergency rings, as its screen promised', async () => {
        const first = await send('Break off and RTB.', { n: 1 });
        const notices = h.x.notified.length;
        vi.setSystemTime(T0 + 2 * MIN);
        const stale = await sendEam(ORG, { id: 14, name: 'Ada' }, { message: 'Hostile contact at the gate.' });
        expect(stale.merged).toBe(false);
        expect(stale.eamId).not.toBe(first.eamId);
        expect(heads(h.db)).toHaveLength(2);
        expect(h.x.notified.length).toBeGreaterThan(notices);
        expect(h.db.rpcCalls[h.db.rpcCalls.length - 1].args.p_merge_secs).toBe(0);
        // The current composer's send in the same window still merges.
        vi.setSystemTime(T0 + 3 * MIN);
        expect((await sendEam(ORG, { id: 14, name: 'Ada' }, { body: 'Regroup on me.', requestId: rid(5) })).merged).toBe(true);
    });
});

describe('a new thread', () => {
    it('freezes its recipients from role ids: the Client role, the departed, the banned, a role merely named Commander and other orgs are out', async () => {
        const out = await send('Break off and RTB.');
        const [head] = heads(h.db);
        expect(out).toMatchObject({ eamId: head.id, lineId: head.id, merged: false, replayed: false, rev: 1, recipients: RECIPIENTS.length, overCap: 0, sentLastHour: 1 });
        const rows = recipientsOf(h.db, head.id);
        expect(rows.map((r) => r.user_id)).toEqual([1, ...RECIPIENTS]);
        // The sender holds a row, acknowledged at send; nobody else does.
        expect(rows.filter((r) => r.acked_rev !== null).map((r) => [r.user_id, r.acked_rev])).toEqual([[1, 1]]);
        // The role ids handed to the snapshot carry no Client role (11) and no permissionless role (16).
        expect(h.db.rpcCalls[0].args.p_role_ids).toEqual([12, 13, 14, 15, 17]);
        expect(h.db.rpcCalls[0].args.p_cap).toBe(EAM_RECIPIENT_CAP);
    });

    it('rings 200 members a call, never the sender, in the org voice, with Kestrel\'s words', async () => {
        // 450 more members on the Member role: three calls.
        for (let i = 100; i < 550; i++) h.db.tables.users.push(member(i, 12, `M${i}`));
        const out = await send('Break off and RTB. Rally at Olisar.');
        const head = String(out.eamId);
        const calls = h.x.notified;
        expect(calls.length).toBe(Math.ceil((RECIPIENTS.length + 450) / EAM_NOTIFY_CHUNK));
        const everyone = calls.flatMap((c) => (c.input.to as { users: number[] }).users);
        expect(everyone).toHaveLength(RECIPIENTS.length + 450);
        expect(new Set(everyone).size).toBe(everyone.length);
        expect(everyone).not.toContain(1);
        for (const { input } of calls) {
            expect((input.to as { users: number[] }).users.length).toBeLessThanOrEqual(200);
            expect(input).toMatchObject({
                organizationId: ORG, kind: 'fyi', category: 'emergency', voice: 'org', source: 'eam', sourceId: head, type: 'eam',
                title: 'Emergency message from Kael', body: 'Open it now.', link: eamAddress(head), excludeUserIds: [1],
            });
            const push = input.push as Exclude<typeof input.push, false | undefined> & { content: (p: unknown) => { title: string; body: string } };
            expect(push).toMatchObject({ tag: eamPushTag(head), requireInteraction: true, renotify: true, ttlSeconds: EAM_PUSH_TTL_S, urgency: 'high', data: { type: 'eam', eamId: head } });
            expect(push.content({ userId: 2, timezone: null, dateFormat: null })).toEqual({ title: 'Night Owls · Emergency', body: 'Kael: Break off and RTB. Rally at Olisar.' });
            expect(typeof push.onSettled).toBe('function');
        }
    });

    it('the bell row never carries the message', async () => {
        await send('Hostile contact at Yela belt.');
        for (const { input } of h.x.notified) {
            expect(`${input.title} ${input.body}`).not.toContain('Yela');
        }
    });

    it('signals { eamId, rev } on the base channel and nothing else', async () => {
        const out = await send('Break off and RTB.');
        const sig = emitted(h.db, 'eam_update');
        expect(sig).toHaveLength(1);
        expect(sig[0].channel).toBe(`db-changes-${ORG}`);
        expect(sig[0].payload).toEqual({ eamId: out.eamId, rev: 1 });
    });

    it('posts to Discord with attribution and stores what happened; the head is stamped fanned out', async () => {
        const out = await send('Break off and RTB. Rally at Olisar.');
        expect(out.discord).toBe('posted');
        expect(h.x.discordSends).toHaveLength(1);
        const { channelId, payload } = h.x.discordSends[0];
        expect(channelId).toBe(DISCORD_CHANNEL);
        // The ping rides alone above the card; the card is the pre-v16 one with its sender named.
        expect(payload.content).toBe('@here');
        const embed = (payload.embeds as Array<Record<string, unknown>>)[0];
        expect(embed.title).toBe('🚨 EMERGENCY ACTION MESSAGE');
        expect(embed.description).toBe('```\nBreak off and RTB. Rally at Olisar.\n```');
        expect(embed.color).toBe(0xdc2626);
        expect(embed.fields).toEqual([
            { name: 'Priority', value: 'Critical · Override Broadcast', inline: true },
            { name: 'Sent by', value: 'Kael', inline: true },
            { name: 'Issued', value: expect.stringMatching(/^<t:\d+:F>$/), inline: true },
        ]);
        expect(embed.footer).toEqual({ text: 'Night Owls Command Authority' });
        const [head] = heads(h.db);
        expect(head).toMatchObject({ discord_channel_id: DISCORD_CHANNEL, discord_message_id: DISCORD_MESSAGE, discord_ping: 'here', discord_outcome: 'posted' });
        expect(head.fanned_out_at).not.toBeNull();
    });

    it('every post and edit carries "Open in MyRSI" to the message in the app, from the org\'s link base', async () => {
        const opts = { appUrl: async () => 'https://owls.myrsi.org/' };
        const out = await sendEam(ORG, KAEL, { body: 'Break off and RTB. Rally at Olisar.', pingTarget: 'here', requestId: rid(1) }, Date.now(), opts);
        const link = `https://owls.myrsi.org/?eam=${out.eamId}`;
        const embed = (h.x.discordSends[0].payload.embeds as Array<Record<string, unknown>>)[0];
        expect(embed.url).toBe(link);
        expect(embed.description).toBe('```\nBreak off and RTB. Rally at Olisar.\n```\n' + `[Open in MyRSI](${link})`);
        // A merge's edit keeps it.
        vi.setSystemTime(T0 + 2 * MIN);
        await sendEam(ORG, { id: 14, name: 'Ada' }, { body: 'Regroup on me.', requestId: rid(2) }, Date.now(), opts);
        const edit = (h.x.discordEdits[0].payload.embeds as Array<Record<string, unknown>>)[0];
        expect(edit).toMatchObject({ url: link, title: '🚨 EMERGENCY ACTION MESSAGE · UPDATED', description: '```\nRegroup on me.\n```\n' + `[Open in MyRSI](${link})` });
        expect(((edit).fields as Array<{ name: string; value: string }>).find((f) => f.name === 'Updated by')?.value).toBe('Ada');
        // A link base that cannot be read never holds the post back: it goes without the link.
        h.x.discordSends.length = 0;
        vi.setSystemTime(T0 + 20 * MIN);
        await sendEam(ORG, KAEL, { body: 'Medical, all hands.', requestId: rid(3) }, Date.now(), { appUrl: async () => { throw new Error('settings down'); } });
        const plain = (h.x.discordSends[0].payload.embeds as Array<Record<string, unknown>>)[0];
        expect(plain).not.toHaveProperty('url');
        expect(JSON.stringify(plain)).not.toContain('Open in MyRSI');
    });

    it('an update merged while the head is still fanning out still reaches Discord, after the post', async () => {
        const gate: { release: (() => void) | null; first: boolean } = { release: null, first: true };
        h.x.discordSend = async () => {
            if (gate.first) {
                gate.first = false;
                await new Promise<void>((resolve) => { gate.release = resolve; });
            }
            return { messageId: DISCORD_MESSAGE };
        };
        const sending = send('Break off and RTB.', { n: 1 });
        await vi.waitFor(() => expect(gate.release).not.toBeNull());
        const merging = sendEam(ORG, { id: 14, name: 'Ada' }, { body: 'Hostile contact at Daymar. Regroup on me.', requestId: rid(2) });
        await vi.waitFor(() => expect(emitted(h.db, 'eam_update')).toHaveLength(2));
        expect(h.x.discordEdits).toHaveLength(0);
        gate.release?.();
        const [, merged] = await Promise.all([sending, merging]);
        expect(merged).toMatchObject({ merged: true, discord: 'edited' });
        const last = h.x.discordEdits[h.x.discordEdits.length - 1];
        const lastCard = (last.payload.embeds as Array<Record<string, unknown>>)[0];
        expect(lastCard).toMatchObject({ title: '🚨 EMERGENCY ACTION MESSAGE · UPDATED', description: '```\nHostile contact at Daymar. Regroup on me.\n```' });
        expect(((lastCard).fields as Array<{ name: string; value: string }>).find((f) => f.name === 'Updated by')?.value).toBe('Ada');
    });

    it('a change another process made while the post was going out is brought onto the post once it is in', async () => {
        const gate: { release: (() => void) | null; first: boolean } = { release: null, first: true };
        h.x.discordSend = async () => {
            if (gate.first) {
                gate.first = false;
                await new Promise<void>((resolve) => { gate.release = resolve; });
            }
            return { messageId: DISCORD_MESSAGE };
        };
        const sending = send('Break off and RTB.', { n: 1 });
        await vi.waitFor(() => expect(gate.release).not.toBeNull());
        // Another replica merges an update: its Discord turn ran in ITS process, where there was nothing to edit yet.
        const { error } = await h.db.client.rpc('eam_send', {
            p_org: ORG, p_sender: 14, p_body: 'Regroup on me at the gate.', p_request: rid(2), p_role_ids: await eamAudienceRoles(ORG),
            p_cap: EAM_RECIPIENT_CAP, p_merge_secs: 600, p_inflight_secs: 30,
        });
        expect(error).toBeNull();
        expect(h.x.discordEdits).toHaveLength(0);
        gate.release?.();
        await sending;
        expect(h.x.discordEdits).toHaveLength(1);
        const synced = (h.x.discordEdits[0].payload.embeds as Array<Record<string, unknown>>)[0];
        expect(synced).toMatchObject({ title: '🚨 EMERGENCY ACTION MESSAGE · UPDATED', description: '```\nRegroup on me at the gate.\n```' });
        expect(((synced).fields as Array<{ name: string; value: string }>).find((f) => f.name === 'Updated by')?.value).toBe('Ada');
    });

    it('a name shaped like a Discord link shows as written in the card, never as a link', async () => {
        await sendEam(ORG, { id: 1, name: '[Click me](https://evil.example)' }, { body: 'Break off and RTB.', pingTarget: 'here', requestId: rid(1) });
        const card = (h.x.discordSends[0].payload.embeds as Array<Record<string, unknown>>)[0];
        const sentBy = (card.fields as Array<{ name: string; value: string }>).find((f) => f.name === 'Sent by')?.value;
        expect(sentBy).toBe('\\[Click me\\](https://evil.example)');
    });

    it('a message cannot close its own block to slip a link into the card', async () => {
        await send('RTB ```[Open](https://evil.example)``` now.');
        const card = (h.x.discordSends[0].payload.embeds as Array<Record<string, unknown>>)[0];
        const description = String(card.description);
        // One block, opened and closed by the card alone: the three backticks the sender typed are broken up.
        expect(description.startsWith('```\n')).toBe(true);
        expect(description.split('```')).toHaveLength(3);
        expect(description).toContain('[Open](https://evil.example)');
    });

    it('an @everyone typed into the message never pings', async () => {
        await send('@everyone break off and RTB.');
        const content = String(h.x.discordSends[0].payload.content);
        expect(content).not.toMatch(/(^|\s)@everyone/);
        expect(content).toBe('@here');
        // The typed @everyone is shown in the card's block, where Discord never pings.
        expect(String((h.x.discordSends[0].payload.embeds as Array<Record<string, unknown>>)[0].description)).toContain('@everyone break off and RTB.');
    });

    it('Discord unset, no bot and a failed post are each stored and said; the send still stands', async () => {
        h.db.tables.settings = h.db.tables.settings.filter((s) => s.key !== 'discordConfig');
        expect((await send('Break off and RTB.', { n: 1 })).discord).toBe('not_set');
        vi.setSystemTime(T0 + 11 * MIN);
        h.db.tables.settings.push({ organization_id: ORG, key: 'discordConfig', value: { eamChannelId: DISCORD_CHANNEL } });
        h.x.secrets = {};
        expect((await send('Abort the operation.', { n: 2 })).discord).toBe('no_bot');
        vi.setSystemTime(T0 + 22 * MIN);
        h.x.secrets = { DISCORD_BOT_TOKEN: 't' };
        h.x.discordSend = async () => ({ error: 'Discord API returned HTTP 500.' });
        expect((await send('Medical, all hands.', { n: 3 })).discord).toBe('failed');
        expect(heads(h.db).map((x) => x.discord_outcome)).toEqual(['not_set', 'no_bot', 'failed']);
        expect(heads(h.db).every((x) => x.fanned_out_at !== null)).toBe(true);
    });

    it('records the transport\'s report as delivery states, first report only', async () => {
        h.x.report = (ids) => ({
            byUser: new Map(ids.filter((id) => id !== 6).map((id) => [id, id === 2 ? { devices: 2, accepted: 1, gone: 0, failed: 1 }
                : id === 3 ? { devices: 1, accepted: 0, gone: 1, failed: 0 }
                    : id === 4 ? { devices: 1, accepted: 0, gone: 0, failed: 1 }
                        : { devices: 0, accepted: 0, gone: 0, failed: 0 }])),
            unreadUserIds: ids.includes(6) ? [6] : [],
        });
        const out = await send('Break off and RTB.');
        await Promise.all(h.x.settled);
        const push = Object.fromEntries(recipientsOf(h.db, out.eamId).map((r) => [r.user_id, r.push]));
        expect(push).toMatchObject({ 2: 'accepted', 3: 'gone', 4: 'failed', 5: 'no_device', 6: 'unknown', 1: 'pending' });
        // A later report never rewrites a recorded state.
        const { recordEamPushOutcomes } = await import('../lib/db/eam');
        await recordEamPushOutcomes(ORG, String(out.eamId), { byUser: new Map([[3, { devices: 1, accepted: 1, gone: 0, failed: 0 }]]), unreadUserIds: [] });
        expect(recipientsOf(h.db, out.eamId).find((r) => r.user_id === 3)?.push).toBe('gone');
    });

    it('a failing notice chunk and a throwing Discord post never fail the send', async () => {
        for (let i = 100; i < 450; i++) h.db.tables.users.push(member(i, 12, `M${i}`));
        h.x.notifyThrows = new Error('spine down');
        h.x.discordSend = async () => { throw new Error('socket hang up'); };
        const out = await send('Break off and RTB.');
        expect(out.discord).toBe('failed');
        expect(h.x.notified.length).toBe(1);               // the first chunk threw; the second still went
        expect(heads(h.db)[0].fanned_out_at).not.toBeNull();
    });
});

describe('a replay, a merge and a new thread', () => {
    it('a replay answers what it did and rings nothing', async () => {
        const first = await send('Break off and RTB.', { n: 7 });
        const notices = h.x.notified.length;
        const again = await send('Break off and RTB.', { n: 7 });
        expect(again).toMatchObject({ eamId: first.eamId, lineId: first.lineId, replayed: true, merged: false, rev: 1, recipients: first.recipients, discord: 'posted' });
        expect(h.x.notified.length).toBe(notices);
        expect(h.x.discordSends).toHaveLength(1);
        expect(heads(h.db)).toHaveLength(1);
        expect(emitted(h.db, 'eam_update')).toHaveLength(1);
    });

    it('a second send inside ten minutes merges: one more line, no rows, no ring, Discord edited, the signal at rev 2', async () => {
        const first = await send('Break off and RTB.', { n: 1 });
        const rowsBefore = h.db.tables.eam_recipients.length;
        const notices = h.x.notified.length;
        vi.setSystemTime(T0 + 2 * MIN);
        const second = await sendEam(ORG, { id: 14, name: 'Ada' }, { body: 'Regroup on me at the Lagrange point.', requestId: rid(2) });
        expect(second).toMatchObject({ eamId: first.eamId, merged: true, replayed: false, rev: 2, discord: 'edited' });
        expect(h.db.tables.eam_recipients.length).toBe(rowsBefore);
        expect(h.x.notified.length).toBe(notices);
        expect(heads(h.db)).toHaveLength(1);
        expect(h.x.discordEdits).toHaveLength(1);
        const edit = h.x.discordEdits[0];
        expect(edit.messageId).toBe(DISCORD_MESSAGE);
        expect((((edit.payload.embeds as Array<Record<string, unknown>>)[0]).fields as Array<{ name: string; value: string }>).find((f) => f.name === 'Updated by')?.value).toBe('Ada');
        expect((edit.payload.allowed_mentions as { parse: string[] }).parse).toEqual([]);
        expect(emitted(h.db, 'eam_update').map((s) => s.payload)).toEqual([{ eamId: first.eamId, rev: 1 }, { eamId: first.eamId, rev: 2 }]);
        // The merge's writer read the thread: their own row rises to the new revision; nobody else's moves.
        const rows = recipientsOf(h.db, first.eamId);
        expect(rows.find((r) => r.user_id === 14)?.acked_rev).toBe(2);
        expect(rows.filter((r) => r.acked_rev !== null).map((r) => r.user_id)).toEqual([1, 14]);
    });

    it('the window runs from the FIRST send: a send at 11 minutes starts a new thread even after a merge at 9', async () => {
        await send('Break off and RTB.', { n: 1 });
        vi.setSystemTime(T0 + 9 * MIN);
        expect((await send('Regroup on me at the gate.', { n: 2 })).merged).toBe(true);
        vi.setSystemTime(T0 + 11 * MIN);
        const third = await send('Medical, all hands.', { n: 3 });
        expect(third.merged).toBe(false);
        expect(heads(h.db)).toHaveLength(2);
        expect(third.sentLastHour).toBe(2);
    });

    it('a stood-down thread is never merged into', async () => {
        const first = await send('Break off and RTB.', { n: 1 });
        vi.setSystemTime(T0 + MIN);
        await standDownEam(ORG, KAEL, { eamId: first.eamId, requestId: rid(50) });
        vi.setSystemTime(T0 + 2 * MIN);
        const next = await send('Hostile contact at the gate.', { n: 2 });
        expect(next.merged).toBe(false);
        expect(next.eamId).not.toBe(first.eamId);
    });

    it('the in-flight guard: a head never stamped is merged into for 30 s only', async () => {
        h.x.discordSend = async () => ({ messageId: DISCORD_MESSAGE });
        const first = await send('Break off and RTB.', { n: 1 });
        // As if its fan-out never finished.
        heads(h.db)[0].fanned_out_at = null;
        vi.setSystemTime(T0 + 20_000);
        expect((await send('Regroup on me.', { n: 2 })).eamId).toBe(first.eamId);
        vi.setSystemTime(T0 + 40_000);
        expect((await send('Abort the operation.', { n: 3 })).eamId).not.toBe(first.eamId);
    });
});

describe('refusals leave nothing behind', () => {
    it('EA003: nobody but the sender receives — a 409 in words, and no head stays', async () => {
        h.db.tables.users = h.db.tables.users.filter((u) => u.id === 1 || u.id === 7 || u.id === 12);
        const err = await send('Break off and RTB.').catch((e) => e);
        expect(err).toBeInstanceOf(RenderableDenial);
        expect(err).toMatchObject({ clientCode: 'EAM_NO_AUDIENCE', httpStatus: 409, message: EAM_WORDS.noAudience });
        expect(h.db.tables.eam_messages).toEqual([]);
        expect(h.db.tables.eam_recipients).toEqual([]);
        expect(h.x.notified).toEqual([]);
        expect(h.x.discordSends).toEqual([]);
    });

    it('an unreadable receive set fails the send with nothing written', async () => {
        h.db.fail = (c) => (c.table === 'role_permissions' ? { code: 'PGRST000', message: DB_SECRET_TEXT } : null);
        const err = await send('Break off and RTB.').catch((e) => e);
        expect(err).toBeInstanceOf(EamAudienceUnavailable);
        expect(err.message).toBe("Couldn't work out who gets it. Nothing was sent.");
        nothingWritten();
    });

    it('a role walk that cannot read every role (over 500) fails the send', async () => {
        for (let i = 0; i < 500; i++) h.db.tables.roles.push({ id: 1000 + i, organization_id: ORG, name: `R${i}`, is_system: false });
        await expect(send('Break off and RTB.')).rejects.toBeInstanceOf(EamAudienceUnavailable);
        nothingWritten();
    });

    it('a database failure on the send never reaches the caller', async () => {
        h.db.failRpc = () => ({ code: 'XX000', message: DB_SECRET_TEXT });
        const err = await send('Break off and RTB.').catch((e) => e);
        expect(err.message).toBe(EAM_WORDS.notSent);
        expect(String(err.message)).not.toContain('DB-TEXT');
        expect(h.x.notified).toEqual([]);
    });

    it('another member\'s request id is refused (EA001) and rings nothing', async () => {
        await send('Break off and RTB.', { n: 4 });
        const notices = h.x.notified.length;
        await expect(sendEam(ORG, { id: 14, name: 'Ada' }, { body: 'Abort the operation.', requestId: rid(4) })).rejects.toBeInstanceOf(EamInputError);
        expect(h.x.notified.length).toBe(notices);
    });

    it('a sender who left the org is refused before any row is written', async () => {
        for (const u of h.db.tables.users) if (u.id === 1) u.deleted_at = new Date(T0).toISOString();
        await expect(send('Break off and RTB.')).rejects.toBeInstanceOf(SecurityDenial);
        expect(h.db.tables.eam_messages).toEqual([]);
    });

    it('throws without an org before touching anything', async () => {
        await expect(sendEam('', KAEL, { body: 'Break off and RTB.' })).rejects.toThrow(/organizationId is required/);
        expect(h.db.calls).toEqual([]);
    });
});

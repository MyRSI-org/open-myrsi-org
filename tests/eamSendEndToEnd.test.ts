// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { EamFakeDb, Row } from './fixtures/eamDb';
import type { Harness } from './fixtures/eamHarness';

// =============================================================================
// The lane suites meet the seam from either side — eamSend stubs notify(), eamPushGate hands notify() a
// notice it built by hand — so this is the one place the send path's OWN notice reaches the spine and
// the socket.
//   - every frozen recipient gets ONE bell row naming the sender, the message never in it; the sender,
//     a Client, a departed or banned member and another org's members get no row and no push;
//   - every device gets Kestrel's words ("{Org} · Emergency" / "{Sender}: {message}"), the thread's tag,
//     TTL 600, urgency high, the data the service worker rings on and the 1c address;
//   - what the transport learned lands on each recipient's row AFTER notify() returned (accepted;
//     gone, its subscription deleted; no device) — the states "who didn't get it" reads;
//   - a stand-down rings the same people again in its own words, on the same tag, the time in each
//     reader's own zone.
// =============================================================================

const h = vi.hoisted(() => ({
    db: null as unknown as EamFakeDb,
    x: null as unknown as Harness,
    wire: [] as Array<{ endpoint: string; payload: string; options: Record<string, unknown> }>,
}));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeEamDb } = await import('./fixtures/eamDb');
    h.db = makeEamDb();
    return { supabase: h.db.client, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
});
// web-push at the socket: the endpoint's path says how the push service answers. Its shape is web-push 4's: named exports, no default.
vi.mock('web-push', () => ({
    setVapidDetails: () => undefined,
    sendNotification: async (sub: { endpoint: string }, payload: string, options: Record<string, unknown>) => {
        h.wire.push({ endpoint: sub.endpoint, payload, options });
        await new Promise((r) => setTimeout(r, 0));
        if (sub.endpoint.includes('/gone/')) throw Object.assign(new Error('Received unexpected response code'), { statusCode: 410 });
        return { statusCode: 201 };
    },
}));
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

const { sendEam, standDownEam } = await import('../lib/db/eam');
const { freshHarness, seedOrg, RECIPIENTS, recipientsOf, rid } = await import('./fixtures/eamHarness');
const { ORG } = await import('./fixtures/eamDb');
const { eamPushTag, eamAddress, EAM_PUSH_TTL_S } = await import('../lib/eam');
const { cache } = await import('../lib/cache');

const T0 = Date.parse('2026-10-02T20:14:00.000Z');
const KAEL = { id: 1, name: 'Kael' };
const ADA = { id: 14, name: 'Ada' };
const LINE = 'Break off and RTB. Regroup at the Port Olisar beacon.';

/**
 * A stored subscription row, as the transport reads it (a uuid id, the blob with its keys). Ids never
 * repeat across tests: a delivery is fire-and-forget, and a late 410 cleanup must never find a later
 * test's row under the same id.
 */
let subSeq = 0;
function device(userId: number, kind: 'ok' | 'gone' = 'ok'): Row {
    subSeq += 1;
    return {
        id: `00000000-0000-4000-8000-${String(subSeq).padStart(12, '0')}`,
        user_id: userId,
        subscription: { endpoint: `https://fcm.googleapis.com/fcm/send/${kind}/${userId}-${subSeq}`, keys: { p256dh: 'p', auth: 'a' } },
    };
}

const wireTo = (userId: number) => h.wire.filter((c) => c.endpoint.includes(`/${userId}-`));
const payloadOf = (call: { payload: string }) => JSON.parse(call.payload) as Record<string, unknown>;
const rowsFor = (userId: number) => (h.db.tables.notifications ?? []).filter((r) => r.user_id === userId);
const hhmm = (ms: number, timeZone: string) =>
    new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone }).format(new Date(ms));

/** Send, then wait for the transport's report to land on every recipient's row (the delivery's tail). */
async function sendAndSettle() {
    const res = await sendEam(ORG, KAEL, { body: LINE, pingTarget: 'none', requestId: rid(1) });
    await vi.waitFor(() => {
        for (const id of RECIPIENTS) expect(recipientsOf(h.db, res.eamId).find((r) => r.user_id === id)?.push, `member ${id}`).not.toBe('pending');
    }, { timeout: 5_000 });
    return res;
}

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
    h.db.reset();
    h.x = freshHarness(h.db);
    h.wire.length = 0;
    cache.clear();
    seedOrg(h.db, T0);
    // Two readers in their own zones (the stand-down's {HH:MM} is theirs).
    for (const u of h.db.tables.users) {
        if (u.id === 2) u.timezone = 'Europe/London';
        if (u.id === 3) u.timezone = 'America/Chicago';
    }
    h.db.tables.push_subscriptions = [
        device(2), device(2, 'gone'), // Wren: one live device, one the push service says is gone
        device(3), // Ash
        device(1), // Kael, the sender: never rung by his own send
        device(7), // Clara, on the Client role: never rung
        device(9), // Banned: never rung
        { ...device(30), user_id: 30 }, // another org's member
    ];
    h.db.tables.notifications = [];
});
afterEach(() => { vi.useRealTimers(); });

describe('a send, end to end: the bell rows, the devices and what the transport learned', () => {
    it('one row per frozen recipient, in the bell words, the message never in a row; nobody else is told', async () => {
        const res = await sendAndSettle();
        expect(res.merged).toBe(false);
        expect(res.recipients).toBe(RECIPIENTS.length);
        const headId = res.eamId;

        const rows = h.db.tables.notifications ?? [];
        expect(rows.map((r) => Number(r.user_id)).sort((a, b) => a - b)).toEqual(RECIPIENTS);
        for (const r of rows) {
            expect(r).toMatchObject({
                organization_id: ORG, type: 'eam', kind: 'fyi', category: 'emergency', voice: 'org', source: 'eam', source_id: headId,
                title: 'Emergency message from Kael', body: 'Open it now.', link: eamAddress(headId),
            });
            expect(JSON.stringify(r)).not.toContain('Port Olisar');
        }
        for (const nobody of [1, 7, 8, 9, 12, 30, 31]) expect(rowsFor(nobody), `member ${nobody}`).toEqual([]);
        // The spine's one id-only signal names exactly the recipients.
        const told = h.db.broadcasts.filter((b) => b.event === 'notification_update').flatMap((b) => b.payload.targetUserIds as number[]);
        expect([...told].sort((a, b) => a - b)).toEqual(RECIPIENTS);
    });

    it("every device gets the sender and the message, on the thread's tag, ten minutes to live, high urgency", async () => {
        const res = await sendAndSettle();
        const headId = res.eamId;
        expect(h.wire).toHaveLength(3);

        for (const call of [...wireTo(2), ...wireTo(3)]) {
            expect(payloadOf(call)).toMatchObject({
                title: 'Night Owls · Emergency',
                body: `Kael: ${LINE}`,
                tag: eamPushTag(headId),
                requireInteraction: true,
                renotify: true,
                data: { type: 'eam', eamId: headId, url: `/${eamAddress(headId)}` },
            });
            expect(call.options).toMatchObject({ TTL: EAM_PUSH_TTL_S, urgency: 'high' });
        }
        expect(wireTo(2)).toHaveLength(2);
        expect(wireTo(3)).toHaveLength(1);
        for (const nobody of [1, 7, 9, 30]) expect(wireTo(nobody), `member ${nobody}`).toEqual([]);
    });

    it("what the transport learned reaches each recipient's row after notify() returned; a gone device is deleted", async () => {
        const res = await sendEam(ORG, KAEL, { body: LINE, pingTarget: 'none', requestId: rid(1) });
        const headId = res.eamId;
        const stateOf = (userId: number) => recipientsOf(h.db, headId).find((r) => r.user_id === userId)?.push;
        // notify() has returned and the send with it; the transport reports later (it never blocks the send).
        expect(RECIPIENTS.every((id) => stateOf(id) === 'pending')).toBe(true);

        await vi.waitFor(() => {
            for (const id of RECIPIENTS) expect(stateOf(id), `member ${id}`).not.toBe('pending');
        }, { timeout: 5_000 });
        expect(stateOf(2)).toBe('accepted'); // one accepted, one gone: accepted
        expect(stateOf(3)).toBe('accepted');
        for (const id of RECIPIENTS.filter((u) => u !== 2 && u !== 3)) expect(stateOf(id), `member ${id}`).toBe('no_device');
        // The sender's own row is acknowledged and never pushed to.
        expect(recipientsOf(h.db, headId).find((r) => r.user_id === 1)).toMatchObject({ acked_rev: 1, push: 'pending' });
        // The subscription the push service called gone is gone; the live ones stay.
        const subs = (h.db.tables.push_subscriptions ?? []).map((s) => String((s.subscription as { endpoint: string }).endpoint));
        expect(subs.some((e) => e.includes('/gone/'))).toBe(false);
        expect(subs.filter((e) => e.includes('/ok/2-'))).toHaveLength(1);
    });
});

describe('a stand-down, end to end', () => {
    it('rings everyone the head was written for but the one standing it down, in its own words, on the same tag', async () => {
        const sent = await sendAndSettle();
        const headId = sent.eamId;
        expect(h.wire).toHaveLength(3);
        h.wire.length = 0;
        const before = (h.db.tables.notifications ?? []).length;

        const down = await standDownEam(ORG, ADA, { eamId: headId, requestId: rid(2) });
        const expected = [1, ...RECIPIENTS].filter((u) => u !== ADA.id).sort((a, b) => a - b);
        expect(down.recipients).toBe(expected.length);

        const fresh = (h.db.tables.notifications ?? []).slice(before);
        expect(fresh.map((r) => Number(r.user_id)).sort((a, b) => a - b)).toEqual(expected);
        for (const r of fresh) expect(r).toMatchObject({ title: 'Emergency message stood down by Ada', body: 'Open it now.', link: eamAddress(headId), voice: 'org', source_id: headId });

        // The sender's device rings now (he did not stand it down); Ada's never does; nor a Client's.
        // Three live devices now: Kael's, Wren's (the gone one went with the send) and Ash's.
        await vi.waitFor(() => expect(h.wire).toHaveLength(3));
        expect(wireTo(1)).toHaveLength(1);
        expect(wireTo(ADA.id)).toEqual([]);
        expect(wireTo(7)).toEqual([]);
        const london = payloadOf(wireTo(2)[0]);
        const chicago = payloadOf(wireTo(3)[0]);
        expect(london).toMatchObject({ title: 'Night Owls · Stood down', tag: eamPushTag(headId), renotify: true, requireInteraction: true });
        expect(london.body).toBe(`Ada stood down the ${hhmm(T0, 'Europe/London')} message.`);
        expect(chicago.body).toBe(`Ada stood down the ${hhmm(T0, 'America/Chicago')} message.`);
        expect(london.body).not.toBe(chicago.body);
    });
});

// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { EamFakeDb } from './fixtures/eamDb';
import type { Harness } from './fixtures/eamHarness';

// =============================================================================
// Two senders at once (fake level). The real race is the substrate's SQL proof
// (S/m17a/sql/prove013.mjs §L: two connections, the second waits on the advisory lock and merges).
// What this pins is that lib/db/eam.ts adds NOTHING outside the one eam_send call that could split a
// thread: no merge decision of its own before the call, no second write after it. With the fake's
// per-org lock modelled, two concurrent sends make ONE thread and ring once; with the lock removed
// (the mutation), the same two calls make TWO threads — so the lock, held inside the function, is
// what makes it one. Two concurrent stand-downs: one winner, one refusal, one ring.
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
        sendDiscordChannelMessage: async (channelId: string, payload: Record<string, unknown>) => { h.x.discordSends.push({ channelId, payload }); return h.x.discordSend(channelId, payload); },
        editDiscordChannelMessage: async (channelId: string, messageId: string, payload: Record<string, unknown>) => { h.x.discordEdits.push({ channelId, messageId, payload }); return h.x.discordEdit(); },
        listGuildChannels: async () => h.x.guildChannels,
    };
});
vi.mock('../lib/secrets.js', async () => (await import('./helpers/secretsMock')).withOrgSecrets({ getOrgSecret: async (_o: string, key: string) => h.x.secrets[key] ?? null }));

const { sendEam, standDownEam } = await import('../lib/db/eam');
const { RenderableDenial } = await import('../lib/errors');
const { freshHarness, seedOrg, heads, rid } = await import('./fixtures/eamHarness');
const { ORG } = await import('./fixtures/eamDb');
const { cache } = await import('../lib/cache');

const T0 = Date.parse('2026-10-02T20:14:00.000Z');

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
    h.db.reset();
    h.x = freshHarness(h.db);
    cache.clear();
    seedOrg(h.db, T0);
});
afterEach(() => { vi.useRealTimers(); });

const twoSends = () => Promise.all([
    sendEam(ORG, { id: 1, name: 'Kael' }, { body: 'Break off and RTB.', requestId: rid(1) }),
    sendEam(ORG, { id: 14, name: 'Ada' }, { body: 'Abort the operation.', requestId: rid(2) }),
]);

describe('two senders at once', () => {
    it('with the lock: one thread, one ring, the second an update line in it', async () => {
        const [a, b] = await twoSends();
        expect(heads(h.db)).toHaveLength(1);
        expect(a.eamId).toBe(b.eamId);
        expect([a.merged, b.merged].sort()).toEqual([false, true]);
        expect(h.db.tables.eam_messages.filter((m) => m.kind === 'update')).toHaveLength(1);
        // The ring went out once: one notice per recipient, for the head only.
        const told = h.x.notified.flatMap((c) => (c.input.to as { users: number[] }).users);
        expect(new Set(told).size).toBe(told.length);
        expect(new Set(h.x.notified.map((c) => c.input.sourceId))).toEqual(new Set([a.eamId]));
        expect(h.x.discordSends).toHaveLength(1);
    });

    it('the mutation: without the lock the same two sends split into two threads (the lock is what makes it one)', async () => {
        h.db.lock = false;
        const [a, b] = await twoSends();
        expect(heads(h.db)).toHaveLength(2);
        expect(a.eamId).not.toBe(b.eamId);
    });
});

describe('two stand-downs at once', () => {
    it('one winner rings; the other is refused in words; one stand-down line', async () => {
        const sent = await sendEam(ORG, { id: 1, name: 'Kael' }, { body: 'Break off and RTB.', requestId: rid(1) });
        h.x.notified.length = 0;
        const results = await Promise.allSettled([
            standDownEam(ORG, { id: 1, name: 'Kael' }, { eamId: sent.eamId, requestId: rid(10) }),
            standDownEam(ORG, { id: 14, name: 'Ada' }, { eamId: sent.eamId, requestId: rid(11) }),
        ]);
        const won = results.filter((r) => r.status === 'fulfilled');
        const lost = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
        expect(won).toHaveLength(1);
        expect(lost).toHaveLength(1);
        expect(lost[0].reason).toBeInstanceOf(RenderableDenial);
        expect(lost[0].reason).toMatchObject({ clientCode: 'EAM_ALREADY_STOOD_DOWN' });
        expect(h.db.tables.eam_messages.filter((m) => m.kind === 'stand_down')).toHaveLength(1);
        const told = h.x.notified.flatMap((c) => (c.input.to as { users: number[] }).users);
        expect(new Set(told).size).toBe(told.length);
    });
});

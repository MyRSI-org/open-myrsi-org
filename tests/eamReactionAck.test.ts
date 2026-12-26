// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { EamFakeDb } from './fixtures/eamDb';
import type { Harness } from './fixtures/eamHarness';

// =============================================================================
// A ✅ on the emergency message is an acknowledgement, driven through the real hooks (lib/discordGateway/carry.ts realGatewayHooks)
// over the EAM fake database, with identity and the dispatcher at their seams.
//   - only ✅ (no custom emoji named so), only on our bot's message, only by a person: everything else is dropped BEFORE any read;
//   - The head is found by its Discord message in THIS org; the acknowledgement is broadcast:eam_ack through the dispatcher at the
//     head's current revision.
//   - a member who is not a recipient moves no row; removing a reaction never un-acknowledges (no remove event is taken);
//   - after a FRESH identify only, heads under 2 h old and not stood down are caught up from up to three pages of GET reactions/✅, at the
//     first revision (when the ✅ was left is not known), and doing it twice changes nothing.
// =============================================================================

const ORG_ID = 'a0000000-0000-4000-8000-00000000000a';
const BOT = '900000000000000009';
const MESSAGE = '300000000000000001';

const h = vi.hoisted(() => ({
    db: null as unknown as EamFakeDb,
    x: null as unknown as Harness,
    linked: new Map<string, number>(),
    clients: new Set<number>(),
    identified: [] as string[],
    /** Per identify: whether a refusal of someone with no member row would be audited. */
    auditUnlinked: [] as boolean[],
    dispatched: [] as Array<{ action: string; payload: Record<string, unknown>; userId: number }>,
    pages: [] as Array<{ channelId: string; messageId: string; after: string | null }>,
    reactors: [] as Array<{ id: string; bot: boolean }>,
}));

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
        editDiscordChannelMessage: async () => ({ ok: true }),
        addMessageReactions: async () => undefined,
        listGuildChannels: async () => h.x.guildChannels,
        listReactionUsers: async (_t: string, channelId: string, messageId: string, _e: string, after: string | null, limit: number) => {
            h.pages.push({ channelId, messageId, after });
            const from = after === null ? 0 : h.reactors.findIndex((u) => u.id === after) + 1;
            return { ok: true, users: h.reactors.slice(from, from + limit) };
        },
    };
});
vi.mock('../lib/secrets.js', async () => (await import('./helpers/secretsMock')).withOrgSecrets({ getOrgSecret: async (_o: string, key: string) => h.x.secrets[key] ?? null }));
vi.mock('../lib/commsBot/identity.js', () => ({
    resolveBotCaller: async (org: string, discordId: string, opts?: { auditUnlinked?: boolean }) => {
        h.identified.push(discordId);
        h.auditUnlinked.push(opts?.auditUnlinked !== false);
        const id = h.linked.get(discordId);
        if (org !== ORG_ID || id === undefined) return { ok: false, reason: 'no_row' };
        if (h.clients.has(id)) return { ok: false, reason: 'client' };
        return { ok: true, ctx: { type: 'TENANT', organizationId: org }, member: { id }, viewer: { id } };
    },
}));
vi.mock('../api/services.js', () => ({
    dispatchBotAction: async (input: { action: string; payload: Record<string, unknown>; user: { id: number }; ctx: { organizationId: string } }) => {
        h.dispatched.push({ action: input.action, payload: input.payload, userId: input.user?.id });
        const { ackEam } = await import('../lib/db/eam');
        try {
            return { status: 200, body: { data: await ackEam(input.ctx.organizationId, input.user.id, input.payload) } };
        } catch (e) {
            return { status: 404, body: { message: (e as Error).message } };
        }
    },
}));

const { sendEam, standDownEam } = await import('../lib/db/eam');
const { freshHarness, seedOrg, recipientsOf, rid } = await import('./fixtures/eamHarness');
const { ORG, OTHER_ORG } = await import('./fixtures/eamDb');
const { cache } = await import('../lib/cache');
const { realGatewayHooks } = await import('../lib/discordGateway/carry');
const { reactionOf, CATCH_UP_PAGE_SIZE } = await import('../lib/discordGateway/reactions');

const T0 = Date.parse('2026-10-02T20:14:00.000Z');
const MIN = 60_000;
const KAEL = { id: 1, name: 'Kael' };
const ADA = { id: 14, name: 'Ada' };
const snow = (n: number): string => `7000000000000${String(n).padStart(5, '0')}`;

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
    h.db.reset();
    h.x = freshHarness(h.db);
    cache.clear();
    seedOrg(h.db, T0);
    h.db.tables.comms_discord_links = [{ organization_id: ORG, enabled: true }];
    h.linked = new Map([[snow(2), 2], [snow(3), 3], [snow(5), 5], [snow(99), 99]]);
    h.clients = new Set();
    h.identified.length = 0;
    h.auditUnlinked.length = 0;
    h.dispatched.length = 0;
    h.pages.length = 0;
    h.reactors = [];
});
afterEach(() => { vi.useRealTimers(); });

const ackedOf = (id: string) => recipientsOf(h.db, id).filter((r) => r.acked_rev !== null).map((r) => [r.user_id, r.acked_rev]);

async function live(): Promise<string> {
    const out = await sendEam(ORG, KAEL, { body: 'Break off and RTB.', pingTarget: 'here', requestId: rid(1) });
    return String(out.eamId);
}

const reaction = (over: Record<string, unknown> = {}) => ({
    name: 'MESSAGE_REACTION_ADD' as const,
    session: 'fresh' as const,
    data: { guild_id: '200000000000000002', channel_id: '100000000000000001', message_id: MESSAGE, message_author_id: BOT, user_id: snow(5), emoji: { id: null, name: '✅' }, member: { user: { id: snow(5) } }, ...over },
});

async function hooks(session: 'fresh' | 'resumed' = 'resumed') {
    const forOrg = (await realGatewayHooks())(ORG);
    await forOrg.onSession?.(session, BOT);
    return forOrg;
}

describe('the first gate: ✅ by a person on our own message, before any read', () => {
    it('anything else is dropped with no read at all: another emoji, a custom ✅, another author, our bot, a bot, a garbled id', async () => {
        await live();
        const forOrg = await hooks();
        const reads = h.db.calls.length;
        for (const over of [
            { emoji: { id: null, name: '👍' } },
            { emoji: { id: '555555555555555555', name: '✅' } },
            { message_author_id: '800000000000000008' },
            { message_author_id: undefined },
            { user_id: BOT },
            { member: { user: { id: snow(5), bot: true } } },
            { user_id: 'nope' },
            { message_id: '12' },
        ]) {
            await forOrg.onDispatch?.(reaction(over));
        }
        expect(h.db.calls.length).toBe(reads);
        expect(h.identified).toEqual([]);
        expect(h.dispatched).toEqual([]);
        expect(reactionOf(reaction().data, null)).toBeNull();
    });
});

describe('a ✅ counts through the one dispatcher', () => {
    it('a recipient\'s ✅ is broadcast:eam_ack at the head\'s current revision, their row alone', async () => {
        const id = await live();
        const forOrg = await hooks();
        await forOrg.onDispatch?.(reaction());
        expect(h.dispatched).toEqual([{ action: 'broadcast:eam_ack', payload: { eamId: id, rev: 1 }, userId: 5 }]);
        expect(ackedOf(id)).toEqual([[1, 1], [5, 1]]);
    });

    it('after an update, a fresh ✅ acknowledges the update', async () => {
        const id = await live();
        vi.setSystemTime(T0 + 2 * MIN);
        await sendEam(ORG, KAEL, { body: 'Hold at the station instead.', pingTarget: 'here', requestId: rid(2) });
        const forOrg = await hooks();
        await forOrg.onDispatch?.(reaction());
        expect(h.dispatched.map((d) => d.payload)).toEqual([{ eamId: id, rev: 2 }]);
        expect(ackedOf(id)).toContainEqual([5, 2]);
    });

    it('a live ✅ keeps the refusal record for someone with no member row', async () => {
        await live();
        const forOrg = await hooks();
        await forOrg.onDispatch?.(reaction({ user_id: snow(42), member: { user: { id: snow(42) } } }));
        expect(h.auditUnlinked).toEqual([true]);
    });

    it('a ✅ a RESUME replays (left while the socket was down) acknowledges the first revision only, never the update', async () => {
        const id = await live();
        vi.setSystemTime(T0 + 2 * MIN);
        await sendEam(ORG, KAEL, { body: 'Hold at the station instead.', pingTarget: 'here', requestId: rid(2) });
        const forOrg = await hooks();
        await forOrg.onDispatch?.({ ...reaction(), replayed: true });
        expect(h.dispatched.map((d) => d.payload)).toEqual([{ eamId: id, rev: 1 }]);
        expect(ackedOf(id)).not.toContainEqual([5, 2]);
    });

    it('unlinked, a Client, or a member who is not a recipient: no count, nothing else written', async () => {
        const id = await live();
        h.clients.add(3);
        const forOrg = await hooks();
        await forOrg.onDispatch?.(reaction({ user_id: snow(42), member: { user: { id: snow(42) } } }));
        await forOrg.onDispatch?.(reaction({ user_id: snow(3), member: { user: { id: snow(3) } } }));
        expect(h.dispatched).toEqual([]);
        await forOrg.onDispatch?.(reaction({ user_id: snow(99), member: { user: { id: snow(99) } } }));
        expect(h.dispatched.map((d) => d.userId)).toEqual([99]);
        expect(ackedOf(id)).toEqual([[1, 1]]);
    });

    it('a message that is not a head of this org reads once and does nothing', async () => {
        const id = await live();
        // Another org's head carrying that message id (a forged or replayed id): never this org's.
        const head = h.db.tables.eam_messages.find((m) => m.id === id)!;
        h.db.tables.eam_messages.push({ ...head, id: 'e0000000-0000-4000-8000-0000000000aa', organization_id: OTHER_ORG, discord_message_id: '300000000000000088' });
        const forOrg = await hooks();
        await forOrg.onDispatch?.(reaction({ message_id: '300000000000000077' }));
        await forOrg.onDispatch?.(reaction({ message_id: '300000000000000088' }));
        expect(h.identified).toEqual([]);
        expect(h.dispatched).toEqual([]);
    });

    it('removing a reaction never un-acknowledges: no remove event is taken', async () => {
        const id = await live();
        const forOrg = await hooks();
        await forOrg.onDispatch?.(reaction());
        await forOrg.onDispatch?.({ ...reaction(), name: 'MESSAGE_REACTION_REMOVE' as never });
        expect(ackedOf(id)).toEqual([[1, 1], [5, 1]]);
        expect(h.dispatched).toHaveLength(1);
    });
});

describe('the catch-up after a fresh identify', () => {
    const settle = async () => { for (let i = 0; i < 50; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); };

    it('a fresh session walks up to three pages of ✅ at the first revision, people only, ours and bots skipped; twice changes nothing', async () => {
        const id = await live();
        vi.setSystemTime(T0 + 2 * MIN);
        await sendEam(ORG, KAEL, { body: 'Hold at the station instead.', pingTarget: 'here', requestId: rid(2) });
        h.reactors = [{ id: BOT, bot: true }, { id: snow(2), bot: false }, { id: '600000000000000006', bot: true }, ...Array.from({ length: 400 }, (_, i) => ({ id: snow(1000 + i), bot: false })), { id: snow(3), bot: false }];
        await hooks('fresh');
        await settle();
        expect(h.pages).toHaveLength(3);
        expect(h.pages.map((p) => p.after)).toEqual([null, snow(1000 + CATCH_UP_PAGE_SIZE - 4), snow(1000 + 2 * CATCH_UP_PAGE_SIZE - 4)]);
        // A ✅ found later is acknowledged at the first revision only: when it was left is not known.
        expect(h.dispatched.filter((d) => d.userId === 2).map((d) => d.payload)).toEqual([{ eamId: id, rev: 1 }]);
        expect(h.dispatched.some((d) => d.userId === 3)).toBe(false); // past the third page
        expect(ackedOf(id)).toContainEqual([2, 1]);
        // The walk asks the identify path not to audit someone with no member row (up to 300 a message); a live ✅ still does.
        expect(h.auditUnlinked.length).toBeGreaterThan(0);
        expect(h.auditUnlinked.every((a) => a === false)).toBe(true);
        // Bots, ours included, are dropped before the identify path is asked.
        expect(h.identified).not.toContain(BOT);
        expect(h.identified).not.toContain('600000000000000006');
        const before = JSON.stringify(recipientsOf(h.db, id));
        h.pages.length = 0;
        h.identified.length = 0;
        await hooks('fresh');
        await settle();
        // The second catch-up ran (the same three pages, the same people asked), and changed nothing.
        expect(h.pages).toHaveLength(3);
        expect(h.identified).toContain(snow(2));
        expect(JSON.stringify(recipientsOf(h.db, id))).toBe(before);
    });

    it('a resumed session catches nothing up; a stood-down head and one over 2 h old are not read', async () => {
        const id = await live();
        h.reactors = [{ id: snow(2), bot: false }];
        await hooks('resumed');
        await settle();
        expect(h.pages).toEqual([]);
        vi.setSystemTime(T0 + 3 * MIN);
        await standDownEam(ORG, ADA, { eamId: id, requestId: rid(3) });
        await hooks('fresh');
        await settle();
        expect(h.pages).toEqual([]);
        h.db.reset(); h.x = freshHarness(h.db); cache.clear(); seedOrg(h.db, T0);
        h.db.tables.comms_discord_links = [{ organization_id: ORG, enabled: true }];
        vi.setSystemTime(T0);
        await live();
        vi.setSystemTime(T0 + 121 * MIN);
        await hooks('fresh');
        await settle();
        expect(h.pages).toEqual([]);
    });
});

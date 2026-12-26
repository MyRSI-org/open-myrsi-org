// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// Publish makes the operation's channel first, and the scheduled event and the announcement point at it; a channel that could not
// be made never blocks the publish or the rest of what it posts (api/actions/operations.ts afterStatusMove, the real one; the
// channel maker, the event and the post are recorded).
// =============================================================================

const h = vi.hoisted(() => ({
    made: { ok: true, channelId: '700000000000000050', made: true } as Record<string, unknown>,
    events: [] as Array<Record<string, unknown>>,
    posts: [] as Array<Record<string, unknown>>,
    makes: [] as Array<[string, string, number | null]>,
    drops: [] as Array<[string, string]>,
    clearance: 0,
    markers: 0,
    special: false,
}));

vi.mock('../lib/supabaseServer.js', () => {
    const rows: Record<string, unknown[]> = {
        operations: [{
            id: '11111111-1111-4111-8111-111111111111', organization_id: 'aaaaaaaa-0000-4000-8000-0000000000a1', name: 'Op Nightfall',
            description: 'Brief', type: 'Combat', scheduled_start: new Date(Date.now() + 3_600_000).toISOString(),
            scheduled_end: new Date(Date.now() + 7_200_000).toISOString(), unit_id: null, location_id: null,
            location_text: null, discord_announcement_channel_id: '700000000000000077', discord_announcement_message_id: null,
            get clearance_level() { return h.clearance; },
            get is_special() { return h.special; },
        }],
        organizations: [{ slug: 'lyra' }],
    };
    const chain = (table: string): Record<string, unknown> => {
        let single = false;
        const c: Record<string, unknown> = {};
        for (const m of ['select', 'eq', 'in', 'is', 'neq', 'order', 'limit', 'update', 'not']) c[m] = () => c;
        c.maybeSingle = () => { single = true; return c; };
        c.single = () => { single = true; return c; };
        c.then = (resolve: (v: unknown) => unknown) => {
            const all = rows[table] ?? [];
            return resolve(single ? { data: all[0] ?? null, error: null } : { data: all, error: null, count: table === 'operation_limiting_markers' ? h.markers : 0 });
        };
        return c;
    };
    return { supabase: { from: chain }, handleSupabaseError: () => undefined };
});
vi.mock('../lib/commsBot/opChannels.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/commsBot/opChannels')>()),
    makeOpChannel: async (org: string, opId: string, actor: number | null) => { h.makes.push([org, opId, actor]); return h.made; },
    dropOpChannelBeforeRun: async (org: string, opId: string) => { h.drops.push([org, opId]); },
}));
vi.mock('../lib/discord.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/discord')>()),
    createGuildScheduledEvent: async (o: Record<string, unknown>) => { h.events.push(o); return { eventId: '500000000000000001' }; },
    postOperationAnnouncementEmbed: async (_ch: string, input: Record<string, unknown>) => { h.posts.push(input); return { messageId: '600000000000000001' }; },
}));

const { afterStatusMove } = await import('../api/actions/operations');
const { buildOperationAnnouncementEmbed } = await import('../lib/discord');
const { OperationStatus } = await import('../types');

const ORG = 'aaaaaaaa-0000-4000-8000-0000000000a1';
const OP = '11111111-1111-4111-8111-111111111111';
const CH = '700000000000000050';

beforeEach(() => {
    h.made = { ok: true, channelId: CH, made: true };
    h.events.length = 0;
    h.posts.length = 0;
    h.makes.length = 0;
    h.drops.length = 0;
    h.clearance = 0;
    h.markers = 0;
    h.special = false;
});

describe('publish and the op channel', () => {
    it('the channel is made first, by the actor, and the event and the announcement point at it', async () => {
        const out = await afterStatusMove('publish', OperationStatus.Planning, OP, ORG, { createDiscordEvent: true, actorId: 1 });
        expect(h.makes).toEqual([[ORG, OP, 1]]);
        expect(out).toMatchObject({ discordChannelId: CH });
        expect(h.events).toEqual([expect.objectContaining({ voiceChannelId: CH })]);
        expect(h.posts).toEqual([expect.objectContaining({ voiceChannelId: CH })]);
    });

    it('a channel that could not be made: one sentence, and the event and the announcement still go', async () => {
        h.made = { ok: false, words: 'The Discord channel couldn\'t be made. Retry it from the Comms tab.' };
        const out = await afterStatusMove('publish', OperationStatus.Planning, OP, ORG, { createDiscordEvent: true, actorId: 1 });
        expect(out).toMatchObject({ discordChannelFailed: 'The Discord channel couldn\'t be made. Retry it from the Comms tab.' });
        expect(h.events).toEqual([expect.objectContaining({ voiceChannelId: null })]);
        expect(h.posts).toHaveLength(1);
    });

    it('the bot off or no category: nothing said, the post as before', async () => {
        h.made = { ok: false, skipped: 'no_category' };
        const out = await afterStatusMove('publish', OperationStatus.Planning, OP, ORG, { createDiscordEvent: false, actorId: 1 });
        expect(out).not.toHaveProperty('discordChannelFailed');
        expect(out).not.toHaveProperty('discordChannelId');
        expect(h.posts).toEqual([expect.objectContaining({ voiceChannelId: null })]);
    });

    it('a move that is not a publish makes no channel', async () => {
        await afterStatusMove('close', OperationStatus.Active, OP, ORG, { actorId: 1 });
        expect(h.makes).toEqual([]);
        expect(h.drops).toEqual([]);
    });

    it('unpublished before it ran: the channel made on publish is taken away, and nothing is made or posted', async () => {
        await afterStatusMove('unpublish', OperationStatus.Scheduled, OP, ORG, { actorId: 1 });
        expect(h.drops).toEqual([[ORG, OP]]);
        expect(h.makes).toEqual([]);
        expect(h.posts).toEqual([]);
    });
});

describe('the scheduled event of a classified operation (guild members include Clients)', () => {
    const leaked = (o: Record<string, unknown>) => JSON.stringify(o).includes('Nightfall') || JSON.stringify(o).includes('Brief');

    it('an open operation: the event carries its name and description', async () => {
        await afterStatusMove('publish', OperationStatus.Planning, OP, ORG, { createDiscordEvent: true, actorId: 1 });
        expect(h.events).toEqual([expect.objectContaining({ name: 'Op Nightfall', description: 'Brief', voiceChannelId: CH })]);
    });

    it('a clearance: named as its channel is (op-111111), no description, neither the name nor the brief sent', async () => {
        h.clearance = 2;
        await afterStatusMove('publish', OperationStatus.Planning, OP, ORG, { createDiscordEvent: true, actorId: 1 });
        expect(h.events).toHaveLength(1);
        expect(h.events[0]).toMatchObject({ name: 'op-111111', voiceChannelId: CH });
        expect(h.events[0].description).toBeUndefined();
        expect(leaked(h.events[0])).toBe(false);
    });

    it('a limiting marker at level 0: the same', async () => {
        h.markers = 1;
        await afterStatusMove('publish', OperationStatus.Planning, OP, ORG, { createDiscordEvent: true, actorId: 1 });
        expect(h.events[0]).toMatchObject({ name: 'op-111111' });
        expect(h.events[0].description).toBeUndefined();
        expect(leaked(h.events[0])).toBe(false);
    });
});

describe('op-xxxxxx everywhere at publish: the event and the announcement of a PIN or classified operation', () => {
    const leaked = (o: unknown) => JSON.stringify(o).includes('Nightfall') || JSON.stringify(o).includes('Brief');
    const embedOf = (input: Record<string, unknown>) => buildOperationAnnouncementEmbed(input as never) as { title: string; description: string };

    // Roster only: a PIN operation's event and announcement point at no channel (makeOpChannel makes it none; held here even when a
    // channel stands, as this mock answers one).
    for (const [kind, set, voice] of [
        ['PIN, open otherwise', () => { h.special = true; }, null],
        ['a clearance', () => { h.clearance = 2; }, CH],
        ['a limiting marker', () => { h.markers = 1; }, CH],
    ] as const) {
        it(`${kind}: the event and the announcement say op-111111, never the name or the brief`, async () => {
            set();
            await afterStatusMove('publish', OperationStatus.Planning, OP, ORG, { createDiscordEvent: true, actorId: 1 });
            expect(h.events[0]).toMatchObject({ name: 'op-111111', voiceChannelId: voice });
            expect(h.events[0].description).toBeUndefined();
            expect(h.posts).toHaveLength(1);
            expect(h.posts[0]).toMatchObject({ name: 'op-111111', restricted: true, voiceChannelId: voice });
            const embed = embedOf(h.posts[0]);
            expect(embed.title).toMatch(/OPERATION: op-111111$/);
            // The T-minus post renders the same input (cron_reminders sendDueOperationStartNotices, postOperationStartingEmbed).
            expect(embedOf({ ...h.posts[0], variant: 'starting' }).title).toMatch(/STARTING SOON: op-111111$/);
            expect(leaked(h.events[0])).toBe(false);
            expect(leaked(h.posts[0])).toBe(false);
            expect(leaked(embed)).toBe(false);
        });
    }

    it('a plain operation: the real name and brief, on both', async () => {
        await afterStatusMove('publish', OperationStatus.Planning, OP, ORG, { createDiscordEvent: true, actorId: 1 });
        expect(h.posts[0]).toMatchObject({ name: 'Op Nightfall', description: 'Brief', restricted: false });
        expect(embedOf(h.posts[0]).title).toMatch(/OPERATION: Op Nightfall$/);
        expect(h.events[0]).toMatchObject({ name: 'Op Nightfall', description: 'Brief' });
    });
});

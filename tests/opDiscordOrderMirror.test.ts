// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';

process.env.APP_URL = 'https://lyra.myrsi.org';

// =============================================================================
// An amendment after publish, mirrored onto Discord (api/actions/operations.ts mirrorOrderToDiscord, through the real
// operation:update and operation:update_series handlers; lib/discord.ts real, Discord at the fetch). The event guild members
// include Clients: a classified operation's scheduled event keeps the op-<6> name and no description.
//               whatever the edit; an edit that classifies the operation (a clearance or a marker) takes its name and brief off; a
//               failed restriction read counts as classified; an operation made open again gets its name and brief back.
//   The embed   every render reads the op channel, so an edit keeps the announcement's "Voice: <#channel>" line publish drew.
// =============================================================================

const OP = '11111111-1111-4111-8111-111111111111';
const ORG = 'aaaaaaaa-0000-4000-8000-0000000000a1';
const EVENT = '500000000000000001';
const ANN_CH = '700000000000000077';
const ANN_MSG = '600000000000000001';
const CH = '700000000000000050';
const NAME = 'Op Black Lantern';
const BRIEF = 'Hit the Nine Tails depot at Yela';
const CH2 = '700000000000000051';

const h = vi.hoisted(() => ({
    embedFail: false,
    clearance: 0,
    markers: 0,
    special: false,
    pinFailOnce: false,
    links: [] as Array<Record<string, unknown>>,
    clearanceFail: false,
    netsFail: false,
    nets: [] as Array<Record<string, unknown>>,
    eventId: '500000000000000001' as string | null,
    annMsg: '600000000000000001' as string | null,
    series: null as null | Record<string, unknown>,
    made: { ok: true, channelId: '700000000000000051', made: true } as Record<string, unknown>,
    dropped: false,
    // 055: the comms log mirror's sessions and the T-minus post an edit that codes the operation takes back.
    sessions: [] as Array<Record<string, unknown>>,
    start: { channel: null as string | null, message: null as string | null },
}));

vi.mock('../lib/supabaseServer.js', () => {
    const rowsOf = (table: string): unknown[] => {
        if (table === 'operations') {
            return [{
                id: '11111111-1111-4111-8111-111111111111', organization_id: 'aaaaaaaa-0000-4000-8000-0000000000a1',
                name: 'Op Black Lantern', description: 'Hit the Nine Tails depot at Yela', type: 'Combat', status: 'Scheduled',
                scheduled_start: new Date(Date.now() + 3_600_000).toISOString(), scheduled_end: new Date(Date.now() + 7_200_000).toISOString(),
                clearance_level: h.clearance, is_special: h.special, unit_id: null, location_id: null, location_text: null,
                discord_event_id: h.eventId, discord_announcement_channel_id: '700000000000000077', discord_announcement_message_id: h.annMsg,
                discord_start_notice_channel_id: h.start.channel, discord_start_notice_message_id: h.start.message,
            }];
        }
        if (table === 'comms_nets') return h.nets;
        if (table === 'comms_discord_links') return h.links;
        if (table === 'comms_log_sessions') return h.sessions;
        if (table === 'organizations') return [{ slug: 'lyra' }];
        if (table === 'security_clearances') return [{ name: 'Secret', level: 2 }];
        return [];
    };
    const chain = (table: string): Record<string, unknown> => {
        let single = false;
        let cols = '';
        const c: Record<string, unknown> = {};
        for (const m of ['eq', 'in', 'is', 'neq', 'order', 'limit', 'update', 'delete', 'not', 'gt', 'lt', 'or']) c[m] = () => c;
        c.select = (s: string) => { cols = s; return c; };
        c.maybeSingle = () => { single = true; return c; };
        c.single = () => { single = true; return c; };
        c.then = (resolve: (v: unknown) => unknown) => {
            // The first PIN read only (the mirror's own); the coded read after it answers.
            if (table === 'operations' && cols === 'is_special' && h.pinFailOnce) {
                h.pinFailOnce = false;
                return resolve({ data: null, error: { code: '57014', message: 'canceled' }, count: null });
            }
            const failed = (table === 'operations' && cols === 'clearance_level' && h.clearanceFail) || (table === 'comms_nets' && h.netsFail)
                || (table === 'operations' && cols.startsWith('id, name, description') && h.embedFail);
            if (failed) return resolve({ data: null, error: { code: '57014', message: 'canceled' }, count: null });
            const all = rowsOf(table);
            return resolve(single ? { data: all[0] ?? null, error: null } : { data: all, error: null, count: table === 'operation_limiting_markers' ? h.markers : 0 });
        };
        return c;
    };
    return { supabase: { from: chain }, handleSupabaseError: () => undefined };
});
vi.mock('../lib/secrets.js', async () => (await import('./helpers/secretsMock')).withOrgSecrets({
    getOrgSecret: async (_org: string, key: string) => (key === 'DISCORD_BOT_TOKEN' ? 'BOT-TOKEN-SECRET' : key === 'DISCORD_GUILD_ID' ? '900000000000000001' : null),
}));
vi.mock('../lib/db/opPhase.js', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    loadOpForWrite: async (a: { operationId: string }) => ({
        operationId: a.operationId, hostOrgId: 'aaaaaaaa-0000-4000-8000-0000000000a1', callerOrg: 'aaaaaaaa-0000-4000-8000-0000000000a1',
        isJoint: false, hostMember: true, pinLocked: false,
        op: { id: a.operationId, status: 'Scheduled', settledAt: null, scheduledStart: null, description: 'x', commsPlanCount: 1, payoutMode: 'equal', seriesId: 's1' },
        flags: { staff: true, deputy: false, onRoster: false },
        lock: { locksAt: null, locked: false },
    }),
}));
vi.mock('../lib/db/opGuests.js', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    withGuestTargets: async (_o: string, _h: string, _c: string, p: unknown) => p,
    guestKeysInAnswer: async (a: unknown) => a,
}));
vi.mock('../lib/db/opSeries.js', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    stampDetachedOnOrderEdit: async () => false,
    clearDetachedStamp: async () => undefined,
    // The series edit's own reach is operationSeries.test.ts's; here the one instance with a post goes through the handler's mirror.
    updateSeries: async (_g: unknown, p: { updates: Record<string, unknown> }, _a: number, _w: unknown, mirror: (id: string, u: Record<string, unknown>) => Promise<void>) => {
        h.series = p.updates;
        await mirror('11111111-1111-4111-8111-111111111111', p.updates);
        return { rev: 2, reached: ['11111111-1111-4111-8111-111111111111'], failed: [], takenOver: false, fillResumes: false };
    },
}));
// The channel's own make and take-away are opDiscordChannel.test.ts's; here what a status move then sends Discord, for real.
vi.mock('../lib/commsBot/opChannels.js', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    makeOpChannel: async () => h.made,
    dropOpChannelBeforeRun: async () => h.dropped,
}));
vi.mock('../lib/db.js', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    updateOperationDetails: async () => ({ id: '11111111-1111-4111-8111-111111111111' }),
}));

const { makeFakeDiscord, route } = await import('./helpers/fakeDiscordRest');
const discord = makeFakeDiscord();
vi.stubGlobal('fetch', discord.fetch);

const { operationActions, afterStatusMove, ANNOUNCEMENT_UNREAD_WORDS } = await import('../api/actions/operations');
const { OperationStatus } = await import('../types');
const { discordSaveWordsOf } = await import('../components/views/operations/plan/orderWrite');

const update = (updates: Record<string, unknown>) =>
    operationActions['operation:update']({ operationId: OP, organizationId: ORG, userId: 1, updates } as never);
const updateSeries = (updates: Record<string, unknown>) =>
    operationActions['operation:update_series']({ operationId: OP, organizationId: ORG, userId: 1, user: { id: 1, permissions: ['operations:manage'] }, rev: 1, updates } as never);

const eventPatches = () => discord.sent().filter((r) => r.method === 'PATCH' && r.path === `/guilds/900000000000000001/scheduled-events/${EVENT}`).map((r) => r.body as Record<string, unknown>);
const embedEdits = () => discord.sent().filter((r) => r.method === 'PATCH' && r.path === `/channels/${ANN_CH}/messages/${ANN_MSG}`)
    .map((r) => ((r.body as { embeds: Array<{ fields?: Array<{ name: string; value: string }> }> }).embeds[0]));

beforeEach(() => {
    h.embedFail = false;
    h.clearance = 0;
    h.markers = 0;
    h.special = false;
    h.pinFailOnce = false;
    h.links = [];
    h.clearanceFail = false;
    h.netsFail = false;
    h.nets = [];
    h.eventId = EVENT;
    h.annMsg = null;
    h.series = null;
    h.made = { ok: true, channelId: CH2, made: true };
    h.dropped = false;
    h.sessions = [];
    h.start = { channel: null, message: null };
    discord.clear();
    discord.on(
        route('PATCH', /^\/guilds\/\d+\/scheduled-events\/\d+$/, () => ({ status: 200, json: { id: EVENT } })),
        route('PATCH', /^\/channels\/\d+\/messages\/\d+$/, () => ({ status: 200, json: { id: ANN_MSG } })),
        route('PATCH', /^\/channels\/\d+$/, () => ({ status: 200, json: { id: CH } })),
    );
});

describe('a classified operation\'s scheduled event after an amendment (guild members include Clients)', () => {
    const classified = (body: Record<string, unknown>) => {
        expect(body).toMatchObject({ name: 'op-111111', description: null });
        expect(JSON.stringify(body)).not.toContain('Black Lantern');
        expect(JSON.stringify(body)).not.toContain('Nine Tails');
    };

    it('a clearance: editing the brief sends no brief, and the event keeps op-111111', async () => {
        h.clearance = 2;
        await update({ description: BRIEF });
        expect(eventPatches()).toHaveLength(1);
        classified(eventPatches()[0]);
    });

    it('a clearance: renaming the operation sends no name', async () => {
        h.clearance = 2;
        await update({ name: NAME });
        expect(eventPatches()).toHaveLength(1);
        classified(eventPatches()[0]);
    });

    it('a limiting marker at level 0: the same', async () => {
        h.markers = 1;
        await update({ name: NAME, description: BRIEF });
        classified(eventPatches()[0]);
    });

    it('a failed restriction read on an edit that could classify it (the clearance, the markers) fails closed', async () => {
        h.clearanceFail = true;
        await update({ clearanceLevel: 2 });
        expect(eventPatches()).toHaveLength(1);
        classified(eventPatches()[0]);
        discord.clear();
        discord.on(route('PATCH', /^\/guilds\/\d+\/scheduled-events\/\d+$/, () => ({ status: 200, json: { id: EVENT } })));
        await update({ markerIds: [5] });
        classified(eventPatches()[0]);
    });

    it('a failed restriction read on a rename or a brief edit leaves the event\'s words as they stand: no op-<6>, no name, no brief', async () => {
        h.clearanceFail = true;
        await update({ description: BRIEF });
        await update({ name: NAME });
        expect(eventPatches()).toEqual([]);
        expect(discord.wire()).not.toContain('Nine Tails');
        // A moved time still goes, and only the time.
        await update({ name: NAME, scheduledStart: '2026-12-01T20:00:00.000Z' });
        expect(eventPatches()).toHaveLength(1);
        expect(Object.keys(eventPatches()[0]).filter((k) => k === 'name' || k === 'description')).toEqual([]);
    });

    it('an edit that raises the clearance takes the name and the brief off the event', async () => {
        h.clearance = 2;
        await update({ clearanceLevel: 2 });
        expect(eventPatches()).toHaveLength(1);
        classified(eventPatches()[0]);
    });

    it('an edit whose announcement cannot be rendered (the operation unread): no edit sent, and the save says so', async () => {
        h.annMsg = ANN_MSG;
        h.embedFail = true;
        h.clearance = 2;
        const out = await update({ clearanceLevel: 2 });
        expect(embedEdits()).toEqual([]);
        expect(out).toMatchObject({ discordAnnouncementKept: ANNOUNCEMENT_UNREAD_WORDS });
        // ... and the editor says it beside Saved.
        expect(discordSaveWordsOf(out)).toBe(ANNOUNCEMENT_UNREAD_WORDS);
    });

    it('an edit that adds a marker does the same', async () => {
        h.markers = 1;
        await update({ markerIds: [5] });
        expect(eventPatches()).toHaveLength(1);
        classified(eventPatches()[0]);
    });

    it('the series edit goes through the same mirror', async () => {
        h.clearance = 2;
        await updateSeries({ name: NAME, description: BRIEF });
        expect(h.series).toEqual({ name: NAME, description: BRIEF });
        expect(eventPatches()).toHaveLength(1);
        classified(eventPatches()[0]);
    });

    it('a moved time on a classified operation sends the times only', async () => {
        h.clearance = 2;
        await update({ scheduledStart: new Date(Date.now() + 9_000_000).toISOString() });
        expect(eventPatches()).toHaveLength(1);
        expect(eventPatches()[0]).toHaveProperty('scheduled_start_time');
        expect(eventPatches()[0]).not.toHaveProperty('name');
        expect(eventPatches()[0]).not.toHaveProperty('description');
    });
});

describe('an open operation\'s scheduled event after an amendment', () => {
    it('a rename sends its name, and only its name', async () => {
        await update({ name: NAME });
        expect(eventPatches()).toEqual([{ name: NAME }]);
    });

    it('a brief edit sends its brief', async () => {
        await update({ description: BRIEF });
        expect(eventPatches()).toEqual([{ description: BRIEF }]);
    });

    it('an edit that lowers the clearance to open gives the event its name and brief back', async () => {
        await update({ clearanceLevel: 0 });
        expect(eventPatches()).toEqual([{ name: NAME, description: BRIEF }]);
    });
});

describe('the announcement\'s Voice line after an amendment', () => {
    beforeEach(() => {
        h.eventId = null;
        h.annMsg = ANN_MSG;
    });
    const voiceOf = (embed: { fields?: Array<{ name: string; value: string }> }) => (embed.fields ?? []).find((f) => f.name === 'Voice')?.value ?? null;

    it('moving the start time keeps "Voice: <#channel>"', async () => {
        h.nets = [{ id: 'n1', discord_channel_id: CH, discord_channel_ours: true }];
        await update({ scheduledStart: new Date(Date.now() + 9_000_000).toISOString() });
        expect(embedEdits()).toHaveLength(1);
        expect(voiceOf(embedEdits()[0])).toBe(`<#${CH}>`);
    });

    it('a rename keeps it too', async () => {
        h.nets = [{ id: 'n1', discord_channel_id: CH, discord_channel_ours: true }];
        await update({ name: NAME });
        expect(voiceOf(embedEdits()[0])).toBe(`<#${CH}>`);
    });

    it('an operation with no channel has no Voice line', async () => {
        await update({ name: NAME });
        expect(embedEdits()).toHaveLength(1);
        expect(voiceOf(embedEdits()[0])).toBeNull();
    });

    it('a failed read of the channel draws no line and the edit still goes', async () => {
        h.netsFail = true;
        await update({ name: NAME });
        expect(embedEdits()).toHaveLength(1);
        expect(voiceOf(embedEdits()[0])).toBeNull();
    });
});

describe('an unpublish takes the op channel, and a publish again makes another: what was posted and made follows it', () => {
    const voiceOf = (embed: { fields?: Array<{ name: string; value: string }> }) => (embed.fields ?? []).find((f) => f.name === 'Voice')?.value ?? null;
    const posts = () => discord.sent().filter((r) => r.method === 'POST' && /^\/channels\/\d+\/messages$/.test(r.path));
    beforeEach(() => {
        h.annMsg = ANN_MSG;
        h.eventId = EVENT;
    });

    it('unpublished, the channel taken away: the announcement loses its Voice line, the event goes back to the dashboard address', async () => {
        h.dropped = true;
        const out = await afterStatusMove('unpublish', OperationStatus.Scheduled, OP, ORG, { actorId: 1 });
        expect(out).toEqual({});
        expect(embedEdits()).toHaveLength(1);
        expect(voiceOf(embedEdits()[0])).toBeNull();
        expect(eventPatches()).toEqual([{
            entity_type: 3, channel_id: null, entity_metadata: { location: expect.stringContaining('lyra') }, scheduled_end_time: expect.any(String),
        }]);
        expect(Date.parse(eventPatches()[0].scheduled_end_time as string)).toBeGreaterThan(Date.now());
        expect(posts()).toEqual([]);
    });

    it('published again: the posted announcement and the event point at the channel just made, and nothing is posted twice', async () => {
        h.nets = [{ id: 'n2', discord_channel_id: CH2, discord_channel_ours: true }];
        const out = await afterStatusMove('publish', OperationStatus.Planning, OP, ORG, { createDiscordEvent: false, actorId: 1 });
        expect(out).toMatchObject({ discordChannelId: CH2 });
        expect(out).not.toHaveProperty('discordEventFailed');
        expect(out).not.toHaveProperty('discordAnnouncementFailed');
        expect(embedEdits()).toHaveLength(1);
        expect(voiceOf(embedEdits()[0])).toBe(`<#${CH2}>`);
        expect(eventPatches()).toEqual([{ entity_type: 2, channel_id: CH2, entity_metadata: null }]);
        expect(posts()).toEqual([]);
    });

    it('the channel kept (Keep op channels on, the bot off): an unpublish and a publish again send Discord nothing of the kind', async () => {
        await afterStatusMove('unpublish', OperationStatus.Scheduled, OP, ORG, { actorId: 1 });
        h.made = { ok: true, channelId: CH, made: false };
        await afterStatusMove('publish', OperationStatus.Planning, OP, ORG, { createDiscordEvent: false, actorId: 1 });
        expect(embedEdits()).toEqual([]);
        expect(eventPatches()).toEqual([]);
    });

    it('Discord refusing the event move: said as the publish says its own, and the publish stands', async () => {
        discord.on(route('PATCH', /^\/guilds\/\d+\/scheduled-events\/\d+$/, () => ({ status: 404, json: {} })));
        const out = await afterStatusMove('publish', OperationStatus.Planning, OP, ORG, { createDiscordEvent: false, actorId: 1 });
        expect(out).toMatchObject({ discordChannelId: CH2, discordEventFailed: 'The linked Discord event no longer exists.' });
    });
});

describe('op-xxxxxx everywhere: a PIN or classified operation after an edit, the event, the embed and the channel', () => {
    const ANN_TITLE = /OPERATION: op-111111$/;
    const channelRenames = () => discord.sent().filter((r) => r.method === 'PATCH' && r.path === `/channels/${CH}`).map((r) => r.body as Record<string, unknown>);
    const said = () => discord.wire();
    beforeEach(() => {
        h.annMsg = ANN_MSG;
        h.nets = [{ id: 'n1', discord_channel_id: CH, discord_channel_ours: true }];
        h.links = [{ enabled: true, state: 'live', last_heartbeat_at: new Date().toISOString(), guild_id: '900000000000000001', keep_op_channels: false }];
    });

    for (const [kind, set] of [
        ['PIN', () => { h.special = true; }],
        ['classified', () => { h.clearance = 2; }],
    ] as const) {
        it(`${kind}: a rename and a brief edit send neither; the event, the embed and the channel say op-111111`, async () => {
            set();
            await update({ name: NAME, description: BRIEF });
            expect(eventPatches()).toEqual([expect.objectContaining({ name: 'op-111111', description: null })]);
            expect(embedEdits()).toHaveLength(1);
            expect((embedEdits()[0] as { title?: string }).title).toMatch(ANN_TITLE);
            expect(channelRenames()).toEqual([{ name: 'op-111111' }]);
            expect(said()).not.toContain('Black Lantern');
            expect(said()).not.toContain('Nine Tails');
        });
    }

    const voiceOf = (embed: { fields?: Array<{ name: string; value: string }> }) => (embed.fields ?? []).find((f) => f.name === 'Voice')?.value ?? null;
    const channelDeletes = () => discord.sent().filter((r) => r.method === 'DELETE' && r.path.startsWith('/channels/')).map((r) => r.path);

    it('roster only: an edit that makes it PIN takes away the channel MyRSI made; the event and the embed say op-111111 and point at no channel', async () => {
        discord.on(route('DELETE', /^\/channels\/\d+$/, () => ({ status: 200, json: {} })));
        h.special = true;
        const out = await update({ isSpecial: true });
        expect(channelDeletes()).toEqual([`/channels/${CH}`]);
        expect(channelRenames()).toEqual([]);
        expect(eventPatches()).toEqual([expect.objectContaining({ name: 'op-111111', description: null, entity_type: 3, channel_id: null })]);
        expect((embedEdits()[0] as { title?: string }).title).toMatch(ANN_TITLE);
        expect(voiceOf(embedEdits()[0])).toBeNull();
        expect(out).not.toHaveProperty('discordChannelFailed');
        expect(said()).not.toContain('Black Lantern');
    });

    it('made PIN with Discord refusing the delete: said on the answer, and still nothing points at the channel', async () => {
        discord.on(route('DELETE', /^\/channels\/\d+$/, () => ({ status: 500, json: {} })));
        h.special = true;
        const out = await update({ isSpecial: true });
        expect(out).toMatchObject({ discordChannelFailed: 'The Discord channel couldn\'t be taken away. Check Connections.' });
        expect(voiceOf(embedEdits()[0])).toBeNull();
        expect(eventPatches()[0]).toMatchObject({ entity_type: 3, channel_id: null });
    });

    it('made PIN while the PIN read fails: the channel is neither deleted nor renamed on a guess, and the answer says so', async () => {
        discord.on(route('DELETE', /^\/channels\/\d+$/, () => ({ status: 200, json: {} })));
        h.nets = [{ id: 'n1', name: NAME, discord_channel_id: CH, discord_channel_ours: true }];
        h.special = true;
        h.pinFailOnce = true;
        const out = await update({ isSpecial: true });
        expect(channelDeletes()).toEqual([]);
        expect(channelRenames()).toEqual([]);
        expect(out).toMatchObject({ discordChannelFailed: 'MyRSI couldn\'t check the Discord channel just now. Save again.' });
        expect(voiceOf(embedEdits()[0])).toBeNull();
        expect(said()).not.toContain('Black Lantern');
    });

    it('the PIN read failing for an operation with no channel MyRSI made: nothing said', async () => {
        h.nets = [];
        h.special = true;
        h.pinFailOnce = true;
        const out = await update({ isSpecial: true });
        expect(out).not.toHaveProperty('discordChannelFailed');
    });

    it('a coding edit whose rename Discord refuses (two renames in ten minutes): said on the answer, and the embed and the event leave the channel', async () => {
        discord.on(route('PATCH', /^\/channels\/\d+$/, () => ({ status: 429, json: { message: 'You are being rate limited.', retry_after: 300 } })));
        h.nets = [{ id: 'n1', name: NAME, discord_channel_id: CH, discord_channel_ours: true }];
        h.clearance = 2;
        const out = await update({ clearanceLevel: 2 });
        expect(out).toMatchObject({ discordChannelFailed: 'The Discord channel couldn\'t be renamed. Check Connections.' });
        expect(voiceOf(embedEdits()[0])).toBeNull();
        expect(eventPatches()[0]).toMatchObject({ name: 'op-111111', entity_type: 3, channel_id: null });
        expect(said()).not.toContain('Black Lantern');
    });

    it('the bot link off: no rename is sent, the answer says the name waits, and the embed and the event leave the channel', async () => {
        h.links = [];
        h.nets = [{ id: 'n1', name: NAME, discord_channel_id: CH, discord_channel_ours: true }];
        h.clearance = 2;
        const out = await update({ clearanceLevel: 2 });
        expect(channelRenames()).toEqual([]);
        expect(out).toMatchObject({ discordChannelFailed: 'The Discord channel keeps its old name until the Discord bot is on.' });
        expect(voiceOf(embedEdits()[0])).toBeNull();
        expect(eventPatches()[0]).toMatchObject({ entity_type: 3, channel_id: null });
    });

    it('a classified operation whose channel holds the code keeps its Voice line, and the event is not moved', async () => {
        h.nets = [{ id: 'n1', name: 'op-111111', discord_channel_id: CH, discord_channel_ours: true }];
        h.clearance = 2;
        await update({ name: NAME });
        expect(channelRenames()).toEqual([]);
        expect(voiceOf(embedEdits()[0])).toBe(`<#${CH}>`);
        expect(eventPatches()[0]).not.toHaveProperty('entity_type');
    });

    it('saving Who can see it with nothing changed sends no rename, however often', async () => {
        h.nets = [{ id: 'n1', name: NAME, discord_channel_id: CH, discord_channel_ours: true }];
        await update({ isSpecial: false, clearanceLevel: 0, markerIds: [] });
        await update({ isSpecial: false, clearanceLevel: 0, markerIds: [] });
        expect(channelRenames()).toEqual([]);
        expect(voiceOf(embedEdits()[0])).toBe(`<#${CH}>`);
    });

    it('a plain operation keeps its real name on all three', async () => {
        await update({ name: NAME });
        expect(eventPatches()).toEqual([{ name: NAME }]);
        expect((embedEdits()[0] as { title?: string }).title).toMatch(/OPERATION: Op Black Lantern$/);
        expect(channelRenames()).toEqual([{ name: NAME }]);
    });

    it('a failed read on an edit that could make it PIN names the channel op-111111; on a rename alone, the channel stands', async () => {
        h.clearanceFail = true;
        await update({ isSpecial: true });
        expect(channelRenames()).toEqual([{ name: 'op-111111' }]);
        discord.clear();
        discord.on(route('PATCH', /^\/channels\/\d+$/, () => ({ status: 200, json: { id: CH } })), route('PATCH', /^\/channels\/\d+\/messages\/\d+$/, () => ({ status: 200, json: { id: ANN_MSG } })));
        await update({ name: NAME });
        expect(channelRenames()).toEqual([]);
    });

    it('a channel MyRSI did not make is never renamed', async () => {
        h.special = true;
        h.nets = [{ id: 'n1', discord_channel_id: CH, discord_channel_ours: false }];
        await update({ isSpecial: true });
        expect(channelRenames()).toEqual([]);
    });
});

// The day's review: an edit that codes the operation takes what MyRSI posted that names it off the guild's channels: the comms log
// mirror's messages and the T-minus starting post.
describe('an edit that makes the operation PIN or classified takes back its comms log posts and its starting post', () => {
    const LOG_CH = '700000000000000099';
    const LOG_MSG = '600000000000000071';
    const START_MSG = '600000000000000072';
    let deleteStatus = 204;
    const messageDeletes = () => discord.sent().filter((r) => r.method === 'DELETE' && /\/messages\/\d+$/.test(r.path)).map((r) => r.path).sort();
    beforeEach(() => {
        deleteStatus = 204;
        h.sessions = [{ id: 's1', mirror_posts: [`${LOG_CH}:${LOG_MSG}`], discord_channel_id: LOG_CH, discord_message_id: LOG_MSG, mirrored_through_id: 'l1' }];
        h.start = { channel: ANN_CH, message: START_MSG };
        discord.on(route('DELETE', /^\/channels\/\d+\/messages\/\d+$/, () => (deleteStatus === 204 ? { status: 204 } : { status: deleteStatus, json: { code: 50001 } })));
    });

    for (const [kind, set, updates] of [
        ['PIN', () => { h.special = true; }, { isSpecial: true }],
        ['classified', () => { h.clearance = 3; }, { clearanceLevel: 3 }],
        ['marked', () => { h.markers = 1; }, { markerIds: [5] }],
    ] as const) {
        it(`made ${kind}: the log's messages and the starting post are deleted, and nothing is said`, async () => {
            set();
            const out = await update(updates as Record<string, unknown>);
            expect(messageDeletes()).toEqual([`/channels/${ANN_CH}/messages/${START_MSG}`, `/channels/${LOG_CH}/messages/${LOG_MSG}`].sort());
            expect(out).not.toHaveProperty('discordPostsKept');
        });
    }

    it('the series edit goes through the same take-back', async () => {
        h.special = true;
        await updateSeries({ isSpecial: true });
        expect(messageDeletes()).toEqual([`/channels/${ANN_CH}/messages/${START_MSG}`, `/channels/${LOG_CH}/messages/${LOG_MSG}`].sort());
    });

    it('an edit that leaves it open (a rename, a time, a lowering to open): nothing is deleted', async () => {
        await update({ name: 'Op Other Name' });
        await update({ scheduledStart: new Date(Date.now() + 9_000_000).toISOString() });
        await update({ clearanceLevel: 0 });
        expect(messageDeletes()).toEqual([]);
    });

    it('Discord keeping them: the answer says so', async () => {
        deleteStatus = 403;
        h.special = true;
        const out = await update({ isSpecial: true }) as Record<string, unknown>;
        expect(out.discordPostsKept).toBe('MyRSI couldn\'t take this operation\'s comms log off Discord.');
    });
});

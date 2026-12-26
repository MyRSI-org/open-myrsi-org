// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// =============================================================================
// The tracker (lib/discordGateway/voiceState.ts) over the real store (lib/db/commsDiscord.ts) on an in-memory PostgREST stand-in, and
// once through a real GatewaySocket on the fake gateway.
//   - a GUILD_CREATE snapshot replaces the org's map; VOICE_STATE_UPDATE joins, moves and leaves;
//   - rows ONLY for channels bound to a Discord voice net; a bot (ours included) never; another guild's event never reaches the map;
//   - a linked member by member id; anyone else (unlinked, departed, deleted, another org's) with user_id NULL;
//   - writes coalesced per org per second; an unbind and a new bind land within the minute;
//   - going down for good deletes the org's rows; nothing kept; the lease or the close taking the socket leaves them for the next holder.
//   - nothing written before this session's snapshot; `seeing` and the supervisor told once it is written; a resume writes it whole again;
//   - the guild gone (GUILD_DELETE, or an outage's GUILD_CREATE): the rows deleted, the map dropped, the supervisor told at once.
// =============================================================================

const h = vi.hoisted(() => ({ db: null as unknown as import('./helpers/discordVoiceDb').VoiceDb }));

vi.mock('../lib/db/notifications', () => ({ notify: async () => ({ recipientIds: [] }) }));
vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    const { makeVoiceDb } = await import('./helpers/discordVoiceDb');
    h.db = makeVoiceDb();
    return { ...actual, supabase: h.db.client };
});

const store = await import('../lib/db/commsDiscord');
const { createVoiceTracker, VOICE_FLUSH_MS, BINDINGS_EVERY_MS } = await import('../lib/discordGateway/voiceState');
const { readCarriedBindings } = await import('../lib/discordGateway/carry');
const { GatewaySocket } = await import('../lib/discordGateway/socket');
const { FakeGateway } = await import('./helpers/fakeGateway');

const ORG = '11111111-1111-4111-8111-111111111111';
const OTHER_ORG = '22222222-2222-4222-8222-222222222222';
const GUILD = '200000000000000002';
const OTHER_GUILD = '200000000000000003';
const BOT = '900000000000000009';
const NET_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const NET_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const NET_T = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const NET_X = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const C1 = '400000000000000001';
const C2 = '400000000000000002';
const C3 = '400000000000000003';
const C9 = '400000000000000009';
const u = (n: number) => `5000000000000000${String(n).padStart(2, '0')}`;

function seed() {
    h.db.tables = {
        comms_nets: [
            { id: NET_A, organization_id: ORG, carrier: 'discord_voice', discord_channel_id: C1 },
            { id: NET_B, organization_id: ORG, carrier: 'discord_voice', discord_channel_id: C2 },
            // A text channel's net: never a voice row.
            { id: NET_T, organization_id: ORG, carrier: 'discord_text', discord_channel_id: C3 },
            // Another org's net on a channel this guild also has.
            { id: NET_X, organization_id: OTHER_ORG, carrier: 'discord_voice', discord_channel_id: C9 },
        ],
        users: [
            { id: 5, organization_id: ORG, discord_id: u(1), deleted_at: null, departed_at: null },
            { id: 6, organization_id: ORG, discord_id: u(2), deleted_at: null, departed_at: '2026-11-01T00:00:00.000Z' },
            { id: 7, organization_id: ORG, discord_id: u(3), deleted_at: '2026-11-01T00:00:00.000Z', departed_at: null },
            { id: 8, organization_id: OTHER_ORG, discord_id: u(4), deleted_at: null, departed_at: null },
            { id: 9, organization_id: ORG, discord_id: u(7), deleted_at: null, departed_at: null },
        ],
        comms_discord_voice: [],
        comms_discord_links: [],
    };
    h.db.calls.length = 0;
}

const realDeps = {
    readBindings: (org: string) => store.readVoiceBindings(org),
    resolveMembers: (org: string, ids: readonly string[]) => store.resolveVoiceMembers(org, ids),
    writeRows: (org: string, rows: readonly import('../lib/discordGateway/voiceState').VoiceRow[]) => store.writeVoiceRows(org, rows),
    clearRows: (org: string) => store.clearVoiceRows(org),
};

const rowsOf = (org: string = ORG) =>
    h.db.tables.comms_discord_voice.filter((r) => r.organization_id === org)
        .map((r) => [r.discord_user_id, r.channel_id, r.net_id, r.user_id])
        .sort((a, b) => String(a[0]).localeCompare(String(b[0])));

const vsu = (userId: string, channelId: string | null, extra: Record<string, unknown> = {}) =>
    ({ name: 'VOICE_STATE_UPDATE' as const, session: 'fresh' as const, data: { guild_id: GUILD, user_id: userId, channel_id: channelId, ...extra } });
const snapshot = (states: Array<Record<string, unknown>>, members: Array<Record<string, unknown>> = []) =>
    ({ name: 'GUILD_CREATE' as const, session: 'fresh' as const, data: { id: GUILD, voice_states: states, members } });

beforeEach(() => {
    vi.useFakeTimers();
    seed();
});
afterEach(() => { vi.useRealTimers(); });

describe('the snapshot, and rows only for bound channels', () => {
    it('GUILD_CREATE: bound channels only, a linked member by id, everyone else NULL, no bot, ours neither', async () => {
        const tracker = createVoiceTracker(realDeps);
        const hooks = tracker.hooks(ORG);
        await hooks.onSession('fresh', BOT);
        await hooks.onDispatch(snapshot([
            { user_id: u(1), channel_id: C1 },                  // linked
            { user_id: u(2), channel_id: C1 },                  // departed: not linked
            { user_id: u(3), channel_id: C2 },                  // deleted: not linked
            { user_id: u(4), channel_id: C2 },                  // another org's member: not linked here
            { user_id: u(5), channel_id: C9 },                  // a channel no net of this org binds
            { user_id: u(6), channel_id: C3 },                  // a text net's channel
            { user_id: u(8), channel_id: C1 },                  // a bot, known from members
            { user_id: u(9), channel_id: C1, member: { user: { id: u(9), bot: true } } },
            { user_id: BOT, channel_id: C1 },                   // our own bot
            { user_id: 'nope', channel_id: C1 },
        ], [{ user: { id: u(8), bot: true } }]));
        expect(rowsOf()).toEqual([]);                          // nothing before the second is up
        await vi.advanceTimersByTimeAsync(VOICE_FLUSH_MS);
        expect(rowsOf()).toEqual([
            [u(1), C1, NET_A, 5],
            [u(2), C1, NET_A, null],
            [u(3), C2, NET_B, null],
            [u(4), C2, NET_B, null],
        ]);
    });

    it('a second snapshot replaces the first whole', async () => {
        const tracker = createVoiceTracker(realDeps);
        const hooks = tracker.hooks(ORG);
        await hooks.onSession('fresh', BOT);
        await hooks.onDispatch(snapshot([{ user_id: u(1), channel_id: C1 }, { user_id: u(2), channel_id: C2 }]));
        await vi.advanceTimersByTimeAsync(VOICE_FLUSH_MS);
        await hooks.onDispatch(snapshot([{ user_id: u(7), channel_id: C2 }]));
        await vi.advanceTimersByTimeAsync(VOICE_FLUSH_MS);
        expect(rowsOf()).toEqual([[u(7), C2, NET_B, 9]]);
        expect([...tracker.peek(ORG)!.entries()]).toEqual([[u(7), C2]]);
    });

    it('an outage\'s GUILD_CREATE (unavailable) is no snapshot of an empty channel: the guild is gone, the rows go and the supervisor is told', async () => {
        const sight: boolean[] = [];
        const tracker = createVoiceTracker(realDeps);
        const hooks = tracker.hooks(ORG, (on) => sight.push(on));
        await hooks.onDispatch(snapshot([{ user_id: u(1), channel_id: C1 }]));
        await vi.advanceTimersByTimeAsync(VOICE_FLUSH_MS);
        expect(sight).toEqual([true]);
        await hooks.onDispatch({ name: 'GUILD_CREATE', session: 'fresh', data: { id: GUILD, unavailable: true, voice_states: [] } });
        expect(sight).toEqual([true, false]);
        expect(hooks.seeing()).toBe(false);
        await vi.advanceTimersByTimeAsync(VOICE_FLUSH_MS + BINDINGS_EVERY_MS);
        expect(rowsOf()).toEqual([]);
    });
});

describe('VOICE_STATE_UPDATE, coalesced per org per second', () => {
    it('a join, a move and a leave inside one second write once; a bot\'s update is never written', async () => {
        const tracker = createVoiceTracker(realDeps);
        const hooks = tracker.hooks(ORG);
        await hooks.onSession('fresh', BOT);
        await hooks.onDispatch(snapshot([]));
        await vi.advanceTimersByTimeAsync(VOICE_FLUSH_MS);
        h.db.calls.length = 0;
        await hooks.onDispatch(vsu(u(1), C1));
        await hooks.onDispatch(vsu(u(7), C1));
        await hooks.onDispatch(vsu(u(1), C2));
        await hooks.onDispatch(vsu(u(8), C1, { member: { user: { id: u(8), bot: true } } }));
        await hooks.onDispatch(vsu(BOT, C1));
        await hooks.onDispatch(vsu(u(7), null));
        await vi.advanceTimersByTimeAsync(VOICE_FLUSH_MS);
        expect(rowsOf()).toEqual([[u(1), C2, NET_B, 5]]);
        // One pass: one read of what is there, then its writes.
        expect(h.db.calls.filter((c) => c.table === 'comms_discord_voice' && c.verb === 'select')).toHaveLength(1);
        await hooks.onDispatch(vsu(u(1), null));
        await vi.advanceTimersByTimeAsync(VOICE_FLUSH_MS);
        expect(rowsOf()).toEqual([]);
    });

    it('an unbind takes its people off within the minute, and a new bind puts them on', async () => {
        const tracker = createVoiceTracker(realDeps);
        const hooks = tracker.hooks(ORG);
        await hooks.onSession('fresh', BOT);
        await hooks.onDispatch(snapshot([{ user_id: u(1), channel_id: C1 }, { user_id: u(7), channel_id: C9 }]));
        await vi.advanceTimersByTimeAsync(VOICE_FLUSH_MS);
        expect(rowsOf()).toEqual([[u(1), C1, NET_A, 5]]);
        h.db.tables.comms_nets = h.db.tables.comms_nets.filter((n) => n.id !== NET_A);
        h.db.tables.comms_nets.push({ id: NET_X, organization_id: ORG, carrier: 'discord_voice', discord_channel_id: C9 });
        await vi.advanceTimersByTimeAsync(BINDINGS_EVERY_MS);
        expect(rowsOf()).toEqual([[u(7), C9, NET_X, 9]]);
    });

    it('a bound channel made private is carried no more within the minute; sight unread keeps the last judged; none judged writes nothing', async () => {
        let open: ReadonlySet<string> | null = new Set([C1, C2]);
        const sightReads: string[] = [];
        const deps = {
            ...realDeps,
            readBindings: (org: string) => readCarriedBindings(org, store.readVoiceBindings, async (o) => { sightReads.push(o); return open; }),
        };
        const tracker = createVoiceTracker(deps);
        const hooks = tracker.hooks(ORG);
        await hooks.onSession('fresh', BOT);
        await hooks.onDispatch(snapshot([{ user_id: u(1), channel_id: C1 }, { user_id: u(7), channel_id: C2 }]));
        await vi.advanceTimersByTimeAsync(VOICE_FLUSH_MS);
        expect(rowsOf()).toEqual([[u(1), C1, NET_A, 5], [u(7), C2, NET_B, 9]]);
        expect(sightReads).toEqual([ORG]);
        // Its occupant leaves the board at the minute's read.
        open = new Set([C1]);
        await vi.advanceTimersByTimeAsync(BINDINGS_EVERY_MS);
        expect(rowsOf()).toEqual([[u(1), C1, NET_A, 5]]);
        // Discord cannot say who sees what.
        open = null;
        await hooks.onDispatch(vsu(u(7), C1));
        await vi.advanceTimersByTimeAsync(BINDINGS_EVERY_MS);
        expect(rowsOf()).toEqual([[u(1), C1, NET_A, 5], [u(7), C1, NET_A, 9]]);

        // A fresh tracker whose first sight read fails carries nothing at all.
        h.db.tables.comms_discord_voice = [];
        const cold = createVoiceTracker(deps).hooks(ORG);
        await cold.onSession('fresh', BOT);
        await cold.onDispatch(snapshot([{ user_id: u(1), channel_id: C1 }]));
        await vi.advanceTimersByTimeAsync(VOICE_FLUSH_MS);
        expect(rowsOf()).toEqual([]);
        expect(cold.seeing()).toBe(false);
    });

    it('readCarriedBindings asks nothing of Discord when no channel is bound', async () => {
        const readOpen = vi.fn(async () => null);
        const out = await readCarriedBindings(ORG, async () => new Map(), readOpen);
        expect(out.size).toBe(0);
        expect(readOpen).not.toHaveBeenCalled();
        await expect(readCarriedBindings(ORG, async () => new Map([[C1, NET_A]]), readOpen)).rejects.toThrow();
    });

    it('a failed write is written whole again by the next change', async () => {
        const tracker = createVoiceTracker(realDeps);
        const hooks = tracker.hooks(ORG);
        await hooks.onDispatch(snapshot([]));
        await vi.advanceTimersByTimeAsync(VOICE_FLUSH_MS);
        await hooks.onDispatch(vsu(u(1), C1));
        h.db.failing.add('comms_discord_voice');
        await vi.advanceTimersByTimeAsync(VOICE_FLUSH_MS);
        expect(rowsOf()).toEqual([]);
        await hooks.onDispatch(vsu(u(7), C2));
        await vi.advanceTimersByTimeAsync(VOICE_FLUSH_MS);
        expect(rowsOf()).toEqual([[u(1), C1, NET_A, 5], [u(7), C2, NET_B, 9]]);
    });
});

describe('down for good: nothing kept', () => {
    it('onDown deletes the org\'s rows, drops the map, and leaves another org\'s rows alone', async () => {
        h.db.tables.comms_discord_voice.push({ organization_id: OTHER_ORG, discord_user_id: u(4), channel_id: C9, net_id: NET_X, user_id: 8 });
        const tracker = createVoiceTracker(realDeps);
        const hooks = tracker.hooks(ORG);
        await hooks.onDispatch(snapshot([{ user_id: u(1), channel_id: C1 }]));
        await vi.advanceTimersByTimeAsync(VOICE_FLUSH_MS);
        await hooks.onDispatch(vsu(u(7), C2));
        await hooks.onDown('asked');
        await vi.advanceTimersByTimeAsync(VOICE_FLUSH_MS + BINDINGS_EVERY_MS);
        expect(rowsOf()).toEqual([]);
        expect(tracker.peek(ORG)).toBeNull();
        expect(rowsOf(OTHER_ORG)).toEqual([[u(4), C9, NET_X, 8]]);
    });

    it('released (the lease or the close took the socket): the map goes, the rows stay for the next holder\'s snapshot', async () => {
        const tracker = createVoiceTracker(realDeps);
        const hooks = tracker.hooks(ORG);
        await hooks.onDispatch(snapshot([{ user_id: u(1), channel_id: C1 }]));
        await vi.advanceTimersByTimeAsync(VOICE_FLUSH_MS);
        await hooks.onDown('released');
        await vi.advanceTimersByTimeAsync(VOICE_FLUSH_MS + BINDINGS_EVERY_MS);
        expect(tracker.peek(ORG)).toBeNull();
        expect(hooks.seeing()).toBe(false);
        expect(rowsOf()).toEqual([[u(1), C1, NET_A, 5]]);
    });
});

describe('the picture is this session\'s, or nothing is written', () => {
    it('before a snapshot nothing is written, not even at the minute; seeing turns, and the supervisor is told, when the snapshot is written', async () => {
        const sight: boolean[] = [];
        const tracker = createVoiceTracker(realDeps);
        const hooks = tracker.hooks(ORG, (on) => sight.push(on));
        await hooks.onSession('fresh', BOT);
        await hooks.onDispatch(vsu(u(1), C1));
        await vi.advanceTimersByTimeAsync(VOICE_FLUSH_MS + BINDINGS_EVERY_MS);
        expect(h.db.calls.filter((c) => c.table === 'comms_discord_voice')).toEqual([]);
        expect(hooks.seeing()).toBe(false);
        expect(sight).toEqual([]);
        await hooks.onDispatch(snapshot([{ user_id: u(1), channel_id: C1 }]));
        expect(hooks.seeing()).toBe(false); // held, not yet written
        await vi.advanceTimersByTimeAsync(VOICE_FLUSH_MS);
        expect(rowsOf()).toEqual([[u(1), C1, NET_A, 5]]);
        expect(hooks.seeing()).toBe(true);
        expect(sight).toEqual([true]);
        await hooks.onDispatch(vsu(u(7), C2));
        await vi.advanceTimersByTimeAsync(VOICE_FLUSH_MS);
        expect(sight).toEqual([true]); // told once a session
    });

    it('a fresh session in a guild outage writes nothing over the last rows, then the guild gone deletes them and tells', async () => {
        h.db.tables.comms_discord_voice.push({ organization_id: ORG, discord_user_id: u(1), channel_id: C1, net_id: NET_A, user_id: 5 });
        const sight: boolean[] = [];
        const tracker = createVoiceTracker(realDeps);
        const hooks = tracker.hooks(ORG, (on) => sight.push(on));
        await hooks.onSession('fresh', BOT);
        await vi.advanceTimersByTimeAsync(BINDINGS_EVERY_MS + VOICE_FLUSH_MS);
        expect(rowsOf()).toEqual([[u(1), C1, NET_A, 5]]); // the minute wrote no empty map over them
        await hooks.onDispatch({ name: 'GUILD_DELETE', session: 'fresh', data: { id: GUILD, unavailable: true } });
        expect(sight).toEqual([false]);
        await vi.advanceTimersByTimeAsync(VOICE_FLUSH_MS);
        expect(rowsOf()).toEqual([]);
        await vi.advanceTimersByTimeAsync(BINDINGS_EVERY_MS);
        expect(rowsOf()).toEqual([]);
    });

    for (const gone of [{ id: GUILD }, { id: GUILD, unavailable: true }]) {
        it(`GUILD_DELETE ${JSON.stringify(gone)}: the map and rows go at once, told; a GUILD_CREATE with voice brings them back`, async () => {
            const sight: boolean[] = [];
            const tracker = createVoiceTracker(realDeps);
            const hooks = tracker.hooks(ORG, (on) => sight.push(on));
            await hooks.onSession('fresh', BOT);
            await hooks.onDispatch(snapshot([{ user_id: u(1), channel_id: C1 }]));
            await vi.advanceTimersByTimeAsync(VOICE_FLUSH_MS);
            await hooks.onDispatch({ name: 'GUILD_DELETE', session: 'fresh', data: gone });
            expect(hooks.seeing()).toBe(false);
            expect(tracker.peek(ORG)?.size).toBe(0);
            // A move Discord reports in the gap is no picture either.
            await hooks.onDispatch(vsu(u(7), C2));
            await vi.advanceTimersByTimeAsync(VOICE_FLUSH_MS + BINDINGS_EVERY_MS);
            expect(rowsOf()).toEqual([]);
            expect(sight).toEqual([true, false]);
            await hooks.onDispatch(snapshot([{ user_id: u(7), channel_id: C2 }]));
            await vi.advanceTimersByTimeAsync(VOICE_FLUSH_MS);
            expect(rowsOf()).toEqual([[u(7), C2, NET_B, 9]]);
            expect(sight).toEqual([true, false, true]);
        });
    }

    it('a resume writes its snapshot whole again (the rows went while it was down), and seeing waits for that write', async () => {
        const sight: boolean[] = [];
        const tracker = createVoiceTracker(realDeps);
        const hooks = tracker.hooks(ORG, (on) => sight.push(on));
        await hooks.onSession('fresh', BOT);
        await hooks.onDispatch(snapshot([{ user_id: u(1), channel_id: C1 }]));
        await vi.advanceTimersByTimeAsync(VOICE_FLUSH_MS);
        // The supervisor's stale mark deleted the rows while the socket was down (markGatewayStale).
        h.db.tables.comms_discord_voice = [];
        await hooks.onSession('resumed', BOT);
        expect(hooks.seeing()).toBe(false);
        await tracker.flushNow(ORG);
        expect(rowsOf()).toEqual([[u(1), C1, NET_A, 5]]);
        expect(hooks.seeing()).toBe(true);
        expect(sight).toEqual([true, true]);
    });

    it('the log counts from this process\'s own last picture, kept through a resume, a fresh session and the guild back; a first picture writes no joined', async () => {
        type From = { from: Array<[string, string, number | null]> | null; joined: boolean };
        const froms: From[] = [];
        const tracker = createVoiceTracker({
            ...realDeps,
            writeRows: (org, rows, logFrom, joined) => {
                froms.push({ from: logFrom === null ? null : [...logFrom].map(([id, s]) => [id, s.channelId, s.userId] as [string, string, number | null]), joined });
                return store.writeVoiceRows(org, rows, logFrom, joined);
            },
        });
        const hooks = tracker.hooks(ORG);
        await hooks.onSession('fresh', BOT);
        await hooks.onDispatch(snapshot([{ user_id: u(1), channel_id: C1 }]));
        await tracker.flushNow(ORG);
        await hooks.onDispatch(vsu(u(1), C2));
        await tracker.flushNow(ORG);
        h.db.tables.comms_discord_voice = [];
        await hooks.onSession('resumed', BOT);
        await tracker.flushNow(ORG);
        await hooks.onSession('fresh', BOT);
        await hooks.onDispatch(snapshot([{ user_id: u(1), channel_id: C2 }]));
        await tracker.flushNow(ORG);
        // The first picture: nobody was seen joining, and no picture of its own (from the table). The move is counted from it.
        expect(froms.slice(0, 2)).toEqual([{ from: null, joined: false }, { from: [[u(1), C1, 5]], joined: true }]);
        // The resume after a stale sweep (its own write, then the flush): from what was seen, never the emptied table.
        expect(froms.slice(2, -1).length).toBeGreaterThan(0);
        for (const f of froms.slice(2, -1)) expect(f).toEqual({ from: [[u(1), C2, 5]], joined: true });
        // A fresh session's first picture: no `joined`, but from what this process last wrote, so a `left` in the gap is told.
        expect(froms.at(-1)).toEqual({ from: [[u(1), C2, 5]], joined: false });
        const k = froms.length;
        await hooks.onDispatch(vsu(u(1), C1));
        await tracker.flushNow(ORG);
        expect(froms[k]).toEqual({ from: [[u(1), C2, 5]], joined: true });
        // The guild coming back after it was gone (the bot removed, an outage): the same.
        await hooks.onDispatch({ name: 'GUILD_DELETE' as const, session: 'fresh' as const, data: { id: GUILD } });
        await tracker.flushNow(ORG);
        expect(rowsOf()).toEqual([]);
        const k2 = froms.length;
        await hooks.onDispatch(snapshot([{ user_id: u(1), channel_id: C1 }]));
        await tracker.flushNow(ORG);
        expect(froms[k2]).toEqual({ from: [[u(1), C1, 5]], joined: false });
        expect(rowsOf()).toEqual([[u(1), C1, NET_A, 5]]);
    });

    it('a fresh session after someone left in the gap passes the left on; a takeover counts from the rows the last holder kept', async () => {
        type Write = import('../lib/discordGateway/voiceState').VoiceStateDeps['writeRows'];
        const froms: Array<{ from: string[] | null; joined: boolean }> = [];
        const record: Write = (org, rows, logFrom, joined) => {
            froms.push({ from: logFrom === null ? null : [...logFrom.keys()].sort(), joined });
            return store.writeVoiceRows(org, rows, logFrom, joined);
        };
        const tracker = createVoiceTracker({ ...realDeps, writeRows: record });
        const hooks = tracker.hooks(ORG);
        await hooks.onSession('fresh', BOT);
        await hooks.onDispatch(snapshot([{ user_id: u(1), channel_id: C1 }, { user_id: u(7), channel_id: C2 }]));
        await tracker.flushNow(ORG);
        // A re-identify (INVALID_SESSION): u(1) left in the gap, and the stale mark emptied the rows meanwhile.
        h.db.tables.comms_discord_voice = [];
        await hooks.onSession('fresh', BOT);
        await hooks.onDispatch(snapshot([{ user_id: u(7), channel_id: C2 }]));
        await tracker.flushNow(ORG);
        expect(froms.at(-1)).toEqual({ from: [u(1), u(7)], joined: false });
        // The lease taken ('released'): the rows stay; the next holder has no picture of its own and counts from them.
        await hooks.onDown('released');
        expect(rowsOf()).toEqual([[u(7), C2, NET_B, 9]]);
        const next = createVoiceTracker({ ...realDeps, writeRows: record });
        const nextHooks = next.hooks(ORG);
        await nextHooks.onSession('fresh', BOT);
        await nextHooks.onDispatch(snapshot([]));
        await next.flushNow(ORG);
        expect(froms.at(-1)).toEqual({ from: null, joined: false });
        expect(rowsOf()).toEqual([]);
    });

    it('a write of the old session landing after a re-identify is what the table holds: the new session counts from it', async () => {
        type Write = import('../lib/discordGateway/voiceState').VoiceStateDeps['writeRows'];
        const froms: Array<{ from: string[] | null; joined: boolean }> = [];
        let hold = false;
        let release: () => void = () => undefined;
        let entered: () => void = () => undefined;
        const inWrite = new Promise<void>((r) => { entered = r; });
        const record: Write = async (org, rows, logFrom, joined) => {
            if (hold) { hold = false; entered(); await new Promise<void>((r) => { release = r; }); }
            froms.push({ from: logFrom === null ? null : [...logFrom.keys()].sort(), joined });
            await store.writeVoiceRows(org, rows, logFrom, joined);
        };
        const tracker = createVoiceTracker({ ...realDeps, writeRows: record });
        const hooks = tracker.hooks(ORG);
        await hooks.onSession('fresh', BOT);
        await hooks.onDispatch(snapshot([{ user_id: u(1), channel_id: C1 }]));
        await tracker.flushNow(ORG);
        // u(1) leaves; that write is out when a re-identify starts. It lands (and tells u(1)'s `left`), then the new session's snapshot.
        hold = true;
        await hooks.onDispatch(vsu(u(1), null));
        await vi.advanceTimersByTimeAsync(VOICE_FLUSH_MS);
        await inWrite;
        await hooks.onSession('fresh', BOT);
        release();
        await tracker.flushNow(ORG);
        expect(rowsOf()).toEqual([]);
        await hooks.onDispatch(snapshot([]));
        await tracker.flushNow(ORG);
        // From the landed write's picture (u(1) already gone), so u(1)'s `left` is not told twice; still no `joined`.
        expect(froms.at(-1)).toEqual({ from: [], joined: false });
        expect(hooks.seeing()).toBe(true);
    });

    it('a write of the old session still running when a fresh one starts does not count as the new picture', async () => {
        const sight: boolean[] = [];
        let release: () => void = () => undefined;
        let entered: () => void = () => undefined;
        const inWrite = new Promise<void>((r) => { entered = r; });
        const tracker = createVoiceTracker({
            ...realDeps,
            writeRows: async (org, rows) => { entered(); await new Promise<void>((r) => { release = r; }); await store.writeVoiceRows(org, rows); },
        });
        const hooks = tracker.hooks(ORG, (on) => sight.push(on));
        await hooks.onSession('fresh', BOT);
        await hooks.onDispatch(snapshot([{ user_id: u(1), channel_id: C1 }]));
        await vi.advanceTimersByTimeAsync(VOICE_FLUSH_MS);
        await inWrite;
        await hooks.onSession('fresh', BOT); // a re-identify while the write is out
        release();
        await tracker.flushNow(ORG);
        expect(hooks.seeing()).toBe(false);
        expect(sight).toEqual([]);
    });
});

describe('through the socket: another guild never reaches the map', () => {
    it('a VOICE_STATE_UPDATE of another guild writes nothing; this guild\'s does', async () => {
        const gw = new FakeGateway();
        const tracker = createVoiceTracker(realDeps);
        const socket = new GatewaySocket({ organizationId: ORG, guildId: GUILD, readToken: async () => 'token', hooks: tracker.hooks(ORG), openSocket: gw.openSocket, fetch: gw.fetch, random: () => 0.5 });
        socket.start();
        await vi.advanceTimersByTimeAsync(50);
        expect(socket.status().phase).toBe('live');
        const ws = gw.open()[0];
        ws.push({ op: 0, t: 'GUILD_CREATE', s: 1, d: { id: GUILD, voice_states: [], members: [] } });
        ws.push({ op: 0, t: 'VOICE_STATE_UPDATE', s: 2, d: { guild_id: OTHER_GUILD, user_id: u(1), channel_id: C1 } });
        await vi.advanceTimersByTimeAsync(VOICE_FLUSH_MS);
        expect(rowsOf()).toEqual([]);
        ws.push({ op: 0, t: 'VOICE_STATE_UPDATE', s: 3, d: { guild_id: GUILD, user_id: u(1), channel_id: C1 } });
        await vi.advanceTimersByTimeAsync(VOICE_FLUSH_MS);
        expect(rowsOf()).toEqual([[u(1), C1, NET_A, 5]]);
        socket.stop('asked');
        await vi.advanceTimersByTimeAsync(10);
        expect(rowsOf()).toEqual([]);
    });
});

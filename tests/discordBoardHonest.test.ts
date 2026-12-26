// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// =============================================================================
// The board never draws a confident "Nobody on it" while the worker cannot see. The real supervisor and socket on the fake gateway, the
// real voice tracker, the real store's link writers and voice rows, and the real readBoardDiscord, over the in-memory PostgREST
// stand-in. Alice (member 5) sits in the bound channel the whole time unless a test moves her; at every sampled second the board either
// shows her or says Unavailable, never a live empty.
//   - the switch off and shutdown mark the org unseen before the sockets close; a lost lease writes nothing and keeps the rows;
//   - a socket seen is written live at once, so a takeover is back before the next minute;
//   - Check again over a live socket is written live again within the minute;
//   - A fresh identify writes nothing before its snapshot.
//   - GUILD_DELETE (the bot removed, or the guild out) is Unavailable at once, told after 15 minutes, and back with a GUILD_CREATE.
// =============================================================================

const h = vi.hoisted(() => ({ db: null as unknown as import('./helpers/discordVoiceDb').VoiceDb, notices: [] as Array<{ body?: unknown }> }));

vi.mock('../lib/db/notifications', () => ({ notify: async (input: { body?: unknown }) => { h.notices.push(input); return { recipientIds: [] }; } }));
vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    const { makeVoiceDb } = await import('./helpers/discordVoiceDb');
    h.db = makeVoiceDb();
    return { ...actual, supabase: h.db.client };
});

const store = await import('../lib/db/commsDiscord');
const { createVoiceTracker } = await import('../lib/discordGateway/voiceState');
const { createGatewaySupervisor, LINK_RELIST_MS } = await import('../lib/discordGateway/supervisor');
const { FakeGateway } = await import('./helpers/fakeGateway');
type Gateway = InstanceType<typeof FakeGateway>;
type Supervisor = ReturnType<typeof createGatewaySupervisor>;

const ORG = '11111111-1111-4111-8111-111111111111';
const APP = '100000000000000001';
const GUILD = '200000000000000002';
const NET = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const C1 = '400000000000000001';
const ALICE = '500000000000000001';
const NETS = [{ netKey: `net:${NET}` as `net:${string}`, netId: NET, channelId: C1 }];

const world = { settings: {} as Record<string, unknown>, fresh: true, lease: { holder: null as string | null, until: 0 } };
const linkRow = (): Record<string, unknown> => h.db.tables.comms_discord_links[0];

function seed(state = 'connecting') {
    h.db.tables = {
        comms_nets: [{ id: NET, organization_id: ORG, carrier: 'discord_voice', discord_channel_id: C1 }],
        users: [{ id: 5, organization_id: ORG, discord_id: ALICE, deleted_at: null, departed_at: null }],
        comms_discord_voice: [],
        comms_discord_links: [{
            organization_id: ORG, enabled: true, application_id: APP, guild_id: GUILD, state, last_heartbeat_at: null, told_lost_at: null,
            updated_at: new Date(Date.now() - 10 * 60_000).toISOString(),
        }],
    };
}

function processFor(worker: string, gw: Gateway): Supervisor {
    const tracker = createVoiceTracker({
        readBindings: (org) => store.readVoiceBindings(org),
        resolveMembers: (org, ids) => store.resolveVoiceMembers(org, ids),
        writeRows: (org, rows) => store.writeVoiceRows(org, rows),
        clearRows: (org) => store.clearVoiceRows(org),
    });
    return createGatewaySupervisor({
        holdLease: async () => {
            const now = Date.now();
            if (world.lease.holder === worker || world.lease.until <= now) { world.lease.holder = worker; world.lease.until = now + 90_000; return true; }
            return false;
        },
        releaseLease: async () => { if (world.lease.holder === worker) world.lease.until = Date.now(); },
        readSettings: async () => ({ settings: world.settings, fresh: world.fresh }),
        listLinks: () => store.listEnabledGatewayLinks(),
        stampHeartbeats: (ids, at) => store.stampGatewayHeartbeats(ids, at),
        writeState: (org, patch, at) => store.writeGatewayState(org, patch, at),
        enterFault: (org, state, at, code) => store.enterGatewayFault(org, state, at, code ?? null),
        markStale: (ids) => store.markGatewayStale(ids),
        markUnseen: (ids) => store.markGatewayUnseen(ids),
        claimLinkLost: (org, at) => store.claimLinkLost(org, at),
        notifyLinkLost: (org, reason) => store.notifyLinkLost(org, reason),
        readToken: async () => 'tok',
        readApplication: async () => ({ ok: false, status: null }),
        interactionsAddress: () => null,
        // Everything the real carry hands on (carry.ts): the sight, whether the socket is live, and each write of the rows.
        hooksFor: (org, onSight, isUp, onRows) => tracker.hooks(org, onSight, isUp, onRows),
        openSocket: gw.openSocket,
        fetch: gw.fetch,
        now: () => Date.now(),
        random: () => 0.5,
    });
}

const run = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const board = () => store.readBoardDiscord(ORG, NETS, Date.now());
type Read = Awaited<ReturnType<typeof board>>;
const shows = (read: Read): number[] | null => (read.configured && read.source === 'live' ? read.nets[0].userIds : null);
const liveEmpty = (read: Read): boolean => read.configured && read.source === 'live' && read.nets[0].userIds.length === 0 && read.nets[0].notLinked === 0;

function snapshotWithAlice(gw: Gateway, seq = 50) {
    const ws = gw.open()[gw.open().length - 1];
    ws.push({ op: 0, t: 'GUILD_CREATE', s: seq, d: { id: GUILD, members: [], voice_states: [{ user_id: ALICE, channel_id: C1 }] } });
}

/** `ms` of time a second at a time, a tick at each whole minute of the clock for every process given, the board read at every second. */
async function watch(ms: number, ticking: Supervisor[] = []): Promise<Read[]> {
    const reads: Read[] = [];
    for (let t = 0; t < ms; t += 1_000) {
        await run(1_000);
        if (new Date().getUTCSeconds() === 0) for (const s of ticking) await s.tick();
        reads.push(await board());
    }
    return reads;
}

/** Up to the board showing Alice live: the tick, the socket, her snapshot. */
async function upWithAlice(s: Supervisor, gw: Gateway) {
    await s.tick();
    await run(2_000);
    snapshotWithAlice(gw);
    await run(2_000);
    expect(shows(await board())).toEqual([5]);
}

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-17T10:00:00Z'));
    world.settings = {};
    world.fresh = true;
    world.lease = { holder: null, until: 0 };
    h.notices.length = 0;
    seed();
});
afterEach(() => { vi.useRealTimers(); });

describe('seen at once', () => {
    it('the row is written live the moment the snapshot lands, not at the next minute', async () => {
        const gw = new FakeGateway();
        const s = processFor('one', gw);
        await s.tick();
        await run(2_000);
        // Live socket, no snapshot yet: the row does not say live over rows that are not this session's.
        expect(linkRow().state).toBe('connecting');
        expect((await board()).configured && (await board() as { source: string }).source).toBe('unavailable');
        snapshotWithAlice(gw);
        await run(2_000);
        expect(linkRow().state).toBe('live');
        expect(shows(await board())).toEqual([5]);
        await s.shutdown();
    });
});

describe('a stop for good under the lease says Unavailable, never an empty channel', () => {
    it('the operator switch off: Unavailable at once and for as long as it is off', async () => {
        const gw = new FakeGateway();
        const s = processFor('one', gw);
        await upWithAlice(s, gw);
        await run(56_000);
        world.settings = { discord_gateway_enabled: false };
        await s.tick();
        await run(10);
        expect(gw.open()).toHaveLength(0);
        expect(linkRow().state).toBe('unavailable');
        expect(await board()).toMatchObject({ source: 'unavailable', reason: 'lost' });
        const reads = await watch(5 * 60_000, [s]);
        expect(reads.filter(liveEmpty)).toHaveLength(0);
        expect(reads.every((r) => r.configured && r.source === 'unavailable')).toBe(true);
        await s.shutdown();
    });

    it('a deploy (the new process booted first): Unavailable from the SIGTERM, Alice back as soon as the new holder sees her', async () => {
        const gw = new FakeGateway();
        const old = processFor('old', gw);
        const neu = processFor('new', gw);
        await upWithAlice(old, gw);
        await neu.tick(); // its boot tick: the lease is the old process's
        await run(56_000);
        await old.tick(); // 10:01:00
        await neu.tick();
        await run(10_000); // 10:01:10, SIGTERM to the old process
        await old.shutdown();
        await run(10);
        expect(await board()).toMatchObject({ source: 'unavailable' });
        expect(h.db.tables.comms_discord_voice).toHaveLength(0);
        // To 10:02:00, where the new process takes the lease; its socket comes up and Alice's snapshot lands seconds later.
        const gap = await watch(50_000 - 10, [neu]);
        expect(gap.filter(liveEmpty)).toHaveLength(0);
        await run(2_000);
        snapshotWithAlice(gw, 70);
        const after = await watch(10_000);
        expect(after.filter(liveEmpty)).toHaveLength(0);
        // Well before the 10:03 tick.
        expect(new Date().toISOString() < '2026-11-17T10:02:30.000Z').toBe(true);
        expect(shows(after[after.length - 1])).toEqual([5]);
        await neu.shutdown();
    });

    it('a lost lease writes nothing: the rows stay, the board shows the last picture until the heartbeat is 90 s old, then Unavailable', async () => {
        const gw = new FakeGateway();
        const s = processFor('one', gw);
        await upWithAlice(s, gw);
        await run(56_000);
        await s.tick(); // 10:01:00, the last heartbeat
        world.lease = { holder: 'other', until: Date.now() + 10 * 60_000 };
        await run(60_000);
        await s.tick(); // 10:02:00: not held, every socket closes
        expect(gw.open()).toHaveLength(0);
        expect(h.db.tables.comms_discord_voice).toHaveLength(1);
        expect(linkRow().state).toBe('live');
        const reads = await watch(60_000, [s]);
        expect(reads.filter(liveEmpty)).toHaveLength(0);
        expect(shows(reads[0])).toEqual([5]);
        expect(reads[reads.length - 1]).toMatchObject({ source: 'unavailable', reason: 'lost' });
    });
});

describe('Check again over a live socket', () => {
    it('the row Turn on wrote connecting is written live again at the next minute, and the board shows Alice', async () => {
        const gw = new FakeGateway();
        const s = processFor('one', gw);
        await upWithAlice(s, gw);
        await run(56_000);
        await s.tick();
        // lib/commsBot/link.ts turnBotOn on the same application and guild, on this server: it pokes the worker (registry.ts
        // pokeGatewayLinks), so the next tick lists the links again.
        Object.assign(linkRow(), { state: 'connecting', told_lost_at: null, updated_at: new Date().toISOString() });
        s.linksChanged();
        expect(await board()).toMatchObject({ source: 'unavailable' });
        await run(60_000);
        await s.tick();
        expect(linkRow().state).toBe('live');
        expect(shows(await board())).toEqual([5]);
        expect(gw.sockets).toHaveLength(1); // the same socket throughout
        await s.shutdown();
    });

    it('written by another server (no poke): live again within LINK_RELIST_MS of the last listing, never later', async () => {
        const gw = new FakeGateway();
        const s = processFor('one', gw);
        await upWithAlice(s, gw);
        await run(56_000);
        await s.tick();
        Object.assign(linkRow(), { state: 'connecting', told_lost_at: null, updated_at: new Date().toISOString() });
        let minutes = 0;
        while (linkRow().state !== 'live' && minutes < 10) {
            await run(60_000);
            await s.tick();
            minutes++;
        }
        expect(linkRow().state).toBe('live');
        expect(minutes).toBeLessThanOrEqual(LINK_RELIST_MS / 60_000);
        expect(shows(await board())).toEqual([5]);
        await s.shutdown();
    });
});

describe('a session that cannot see yet writes nothing that says it can', () => {
    it('a resume after the stale sweep: Unavailable while down, the rows written whole before the row says live', async () => {
        const gw = new FakeGateway();
        const s = processFor('one', gw);
        await upWithAlice(s, gw);
        await run(56_000);
        await s.tick(); // 10:01:00
        gw.answerIdentify = false;
        gw.open()[0].hangUp(1006);
        const down = await watch(3 * 60_000, [s]);
        expect(down.filter(liveEmpty)).toHaveLength(0);
        expect(linkRow().state).toBe('unavailable');
        expect(h.db.tables.comms_discord_voice).toHaveLength(0);
        gw.answerIdentify = true; // the next retry resumes: Discord replays nothing for Alice, who never moved
        const back = await watch(2 * 60_000, [s]);
        expect(back.filter(liveEmpty)).toHaveLength(0);
        expect(gw.sockets.flatMap((x) => x.frames).filter((f) => f.op === 6).length).toBeGreaterThan(0);
        expect(shows(back[back.length - 1])).toEqual([5]);
        await s.shutdown();
    });

    it('a fresh identify into a guild outage: Unavailable, the minute writes no empty map, Alice back with the guild', async () => {
        const gw = new FakeGateway();
        const s = processFor('one', gw);
        await upWithAlice(s, gw);
        // Discord ends the session (op 9, not resumable): the socket identifies afresh, and the guild is out.
        gw.open()[0].push({ op: 9, d: false });
        await run(6_000);
        expect(gw.open()).toHaveLength(1);
        gw.open()[0].push({ op: 0, t: 'GUILD_DELETE', s: 2, d: { id: GUILD, unavailable: true } });
        await run(10);
        expect(await board()).toMatchObject({ source: 'unavailable' });
        const out = await watch(3 * 60_000, [s]);
        expect(out.filter(liveEmpty)).toHaveLength(0);
        expect(out.every((r) => r.configured && r.source === 'unavailable')).toBe(true);
        snapshotWithAlice(gw, 3);
        await run(2_000);
        expect(shows(await board())).toEqual([5]);
        await s.shutdown();
    });
});

describe('the guild gone (GUILD_DELETE)', () => {
    for (const gone of [{ id: GUILD }, { id: GUILD, unavailable: true }]) {
        it(`${JSON.stringify(gone)}: Unavailable at once, told after 15 minutes, back with a GUILD_CREATE`, async () => {
            const gw = new FakeGateway();
            const s = processFor('one', gw);
            await upWithAlice(s, gw);
            gw.open()[0].push({ op: 0, t: 'GUILD_DELETE', s: 60, d: gone });
            await run(10);
            expect(await board()).toMatchObject({ source: 'unavailable' });
            const reads = await watch(30 * 60_000, [s]);
            expect(reads.filter((r) => shows(r) !== null)).toHaveLength(0);
            expect(h.notices).toHaveLength(1);
            expect(s.snapshot().sockets.map((x) => x.status.phase)).toEqual(['live']);
            snapshotWithAlice(gw, 61);
            await run(2_000);
            expect(shows(await board())).toEqual([5]);
            await s.shutdown();
        });
    }

    it('a process that starts while the bot is not in the guild (no GUILD_CREATE ever) never reads live', async () => {
        const gw = new FakeGateway();
        const s = processFor('one', gw);
        await s.tick();
        const reads = await watch(20 * 60_000, [s]);
        expect(reads.filter((r) => shows(r) !== null)).toHaveLength(0);
        expect(s.snapshot().sockets.map((x) => x.status.phase)).toEqual(['live']);
        expect(h.notices).toHaveLength(1);
        await s.shutdown();
    });

    it('url_lost keeps its name: unseen takes its heartbeat instead, and the next minute stamps it again once seen', async () => {
        seed('url_lost');
        const gw = new FakeGateway();
        const s = processFor('one', gw);
        await s.tick();
        await run(2_000);
        snapshotWithAlice(gw);
        await run(58_000);
        await s.tick();
        expect(shows(await board())).toEqual([5]);
        gw.open()[0].push({ op: 0, t: 'GUILD_DELETE', s: 60, d: { id: GUILD } });
        await run(10);
        expect(linkRow()).toMatchObject({ state: 'url_lost', last_heartbeat_at: null });
        expect(await board()).toMatchObject({ source: 'unavailable' });
        snapshotWithAlice(gw, 61);
        const reads = await watch(60_000, [s]);
        expect(reads.filter(liveEmpty)).toHaveLength(0);
        expect(linkRow().state).toBe('url_lost');
        expect(shows(reads[reads.length - 1])).toEqual([5]);
        await s.shutdown();
    });
});

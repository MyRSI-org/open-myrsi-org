// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// =============================================================================
// The Discord voice minute reads only what can change its set. The real tracker over the real store on the in-memory PostgREST
// stand-in, the sight a counted stand-in (its own cost is tests/discordGuildSightSecrets.test.ts's).
//   - nobody in the guild's voice: no bindings read, no sight read, no table read a minute (before: two statements and a sight read);
//   - people present and nothing changed: the bindings, who is linked and the sight a minute, the table not (before: read a minute);
//   - a change, a failed write, the supervisor's rowsTouched over a live socket, or the backstop (TABLE_CHECK_EVERY_MS) reads the table
//     and makes it the set again;
//   - a join after a quiet stretch reads the bindings afresh; the supervisor is told after every write of the rows (onRows).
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
const { createVoiceTracker, VOICE_FLUSH_MS, BINDINGS_EVERY_MS, TABLE_CHECK_EVERY_MS } = await import('../lib/discordGateway/voiceState');
const { readCarriedBindings } = await import('../lib/discordGateway/carry');
type VoiceRow = import('../lib/discordGateway/voiceState').VoiceRow;

const ORG = '11111111-1111-4111-8111-111111111111';
const GUILD = '200000000000000002';
const BOT = '900000000000000009';
const NET_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const NET_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const C1 = '400000000000000001';
const C2 = '400000000000000002';
const U1 = '500000000000000001';
const U7 = '500000000000000007';

let sightReads = 0;
let rowsTold = 0;
const deps = {
    readBindings: (org: string) => readCarriedBindings(org, store.readVoiceBindings, async () => { sightReads++; return new Set([C1, C2]); }),
    resolveMembers: (org: string, ids: readonly string[]) => store.resolveVoiceMembers(org, ids),
    writeRows: (org: string, rows: readonly VoiceRow[], logFrom: Parameters<typeof store.writeVoiceRows>[2], joined: boolean) => store.writeVoiceRows(org, rows, logFrom, joined),
    clearRows: (org: string) => store.clearVoiceRows(org),
};

const rowsOf = () => h.db.tables.comms_discord_voice.filter((r) => r.organization_id === ORG)
    .map((r) => [r.discord_user_id, r.channel_id, r.net_id, r.user_id]).sort((a, b) => String(a[0]).localeCompare(String(b[0])));

/** What one voice minute sent: statements by table and verb, and sight reads. */
async function minuteMeasured(ms: number = BINDINGS_EVERY_MS) {
    const from = h.db.calls.length;
    const sightFrom = sightReads;
    await vi.advanceTimersByTimeAsync(ms);
    const calls = h.db.calls.slice(from);
    const n = (table: string, verb: string) => calls.filter((c) => c.table === table && c.verb === verb).length;
    return { nets: n('comms_nets', 'select'), users: n('users', 'select'), voiceReads: n('comms_discord_voice', 'select'), voiceWrites: calls.filter((c) => c.table === 'comms_discord_voice' && c.verb !== 'select').length, sight: sightReads - sightFrom };
}

async function upWith(states: Array<{ user_id: string; channel_id: string }>) {
    const tracker = createVoiceTracker(deps);
    const hooks = tracker.hooks(ORG, undefined, () => true, () => { rowsTold++; });
    await hooks.onSession('fresh', BOT);
    await hooks.onDispatch({ name: 'GUILD_CREATE', session: 'fresh', data: { id: GUILD, voice_states: states, members: [] } });
    await vi.advanceTimersByTimeAsync(VOICE_FLUSH_MS);
    expect(hooks.seeing()).toBe(true);
    return { tracker, hooks };
}

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-17T10:00:00Z'));
    h.db.tables = {
        comms_nets: [
            { id: NET_A, organization_id: ORG, carrier: 'discord_voice', discord_channel_id: C1 },
        ],
        users: [
            { id: 5, organization_id: ORG, discord_id: U1, deleted_at: null, departed_at: null },
            { id: 9, organization_id: ORG, discord_id: U7, deleted_at: null, departed_at: null },
        ],
        comms_discord_voice: [],
        comms_discord_links: [],
    };
    h.db.calls.length = 0;
    sightReads = 0;
    rowsTold = 0;
});
afterEach(() => { vi.useRealTimers(); });

describe('an idle minute reads only what can change the set', () => {
    it('nobody in the guild\'s voice: nothing read a minute; the backstop reads the table once in TABLE_CHECK_EVERY_MS', async () => {
        const { hooks } = await upWith([]);
        const minutes = [];
        for (let i = 0; i < 10; i++) minutes.push(await minuteMeasured());
        // Before: every minute one comms_nets read, one comms_discord_voice read and a sight read.
        expect(minutes.map((m) => m.nets + m.users + m.sight + m.voiceWrites)).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
        expect(minutes.map((m) => m.voiceReads)).toEqual([0, 0, 0, 0, 0, 1, 0, 0, 0, 0]);
        expect(TABLE_CHECK_EVERY_MS).toBe(5 * 60_000);
        expect(hooks.seeing()).toBe(true);
        expect(rowsOf()).toEqual([]);
    });

    it('people present, nothing changed: the bindings, who is linked and the sight a minute, the table not', async () => {
        await upWith([{ user_id: U1, channel_id: C1 }]);
        expect(rowsOf()).toEqual([[U1, C1, NET_A, 5]]);
        const minutes = [];
        for (let i = 0; i < 4; i++) minutes.push(await minuteMeasured());
        // Before: the same, plus a comms_discord_voice read every minute.
        expect(minutes).toEqual(Array(4).fill({ nets: 1, users: 1, voiceReads: 0, voiceWrites: 0, sight: 1 }));
    });

    it('a change lands within the second, and its write reads the table first, as before', async () => {
        const { hooks } = await upWith([{ user_id: U1, channel_id: C1 }]);
        await hooks.onDispatch({ name: 'VOICE_STATE_UPDATE', session: 'fresh', data: { guild_id: GUILD, user_id: U7, channel_id: C1 } });
        const m = await minuteMeasured(VOICE_FLUSH_MS);
        expect(m.voiceReads).toBe(1);
        expect(rowsOf()).toEqual([[U1, C1, NET_A, 5], [U7, C1, NET_A, 9]]);
        await hooks.onDispatch({ name: 'VOICE_STATE_UPDATE', session: 'fresh', data: { guild_id: GUILD, user_id: U7, channel_id: null } });
        await vi.advanceTimersByTimeAsync(VOICE_FLUSH_MS);
        expect(rowsOf()).toEqual([[U1, C1, NET_A, 5]]);
    });

    it('a join after a quiet stretch reads the bindings afresh: a channel bound while nobody was in voice is carried', async () => {
        const { hooks } = await upWith([]);
        for (let i = 0; i < 3; i++) await minuteMeasured();
        h.db.tables.comms_nets.push({ id: NET_B, organization_id: ORG, carrier: 'discord_voice', discord_channel_id: C2 });
        await hooks.onDispatch({ name: 'VOICE_STATE_UPDATE', session: 'fresh', data: { guild_id: GUILD, user_id: U7, channel_id: C2 } });
        const m = await minuteMeasured(VOICE_FLUSH_MS);
        expect(m.sight).toBe(1);
        expect(m.nets).toBeGreaterThanOrEqual(1); // the bindings (the comms log's line may read the net too)
        expect(rowsOf()).toEqual([[U7, C2, NET_B, 9]]);
    });
});

describe('what the tracker cannot vouch for is read again', () => {
    it('the supervisor\'s rowsTouched over a live socket: the table is read and made the set within the second', async () => {
        const { hooks } = await upWith([{ user_id: U1, channel_id: C1 }]);
        h.db.tables.comms_discord_voice = []; // the stale mark, or Turn off and on in another process
        hooks.rowsTouched();
        await vi.advanceTimersByTimeAsync(VOICE_FLUSH_MS);
        expect(rowsOf()).toEqual([[U1, C1, NET_A, 5]]);
    });

    it('a change no writer told of is made right by the backstop, within TABLE_CHECK_EVERY_MS and a minute', async () => {
        await upWith([{ user_id: U1, channel_id: C1 }]);
        h.db.tables.comms_discord_voice = [];
        await vi.advanceTimersByTimeAsync(TABLE_CHECK_EVERY_MS - 2 * BINDINGS_EVERY_MS);
        expect(rowsOf()).toEqual([]);
        await vi.advanceTimersByTimeAsync(3 * BINDINGS_EVERY_MS);
        expect(rowsOf()).toEqual([[U1, C1, NET_A, 5]]);
    });

    it('a failed write is not trusted: the next minute reads the table and writes the set, with nothing changed', async () => {
        const { hooks } = await upWith([{ user_id: U1, channel_id: C1 }]);
        await hooks.onDispatch({ name: 'VOICE_STATE_UPDATE', session: 'fresh', data: { guild_id: GUILD, user_id: U7, channel_id: C1 } });
        h.db.failing.add('comms_discord_voice');
        await vi.advanceTimersByTimeAsync(VOICE_FLUSH_MS);
        expect(rowsOf()).toEqual([[U1, C1, NET_A, 5]]);
        const m = await minuteMeasured();
        expect(m.voiceReads).toBe(1);
        expect(rowsOf()).toEqual([[U1, C1, NET_A, 5], [U7, C1, NET_A, 9]]);
    });

    it('the supervisor is told after every write of the rows, landed or failed, and never for a skipped minute', async () => {
        const { hooks } = await upWith([{ user_id: U1, channel_id: C1 }]);
        expect(rowsTold).toBe(1);
        await minuteMeasured();
        expect(rowsTold).toBe(1);
        await hooks.onDispatch({ name: 'VOICE_STATE_UPDATE', session: 'fresh', data: { guild_id: GUILD, user_id: U7, channel_id: C1 } });
        h.db.failing.add('comms_discord_voice');
        await vi.advanceTimersByTimeAsync(VOICE_FLUSH_MS);
        expect(rowsTold).toBe(2);
        await minuteMeasured();
        expect(rowsTold).toBe(3);
    });
});

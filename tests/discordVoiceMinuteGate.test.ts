import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// =============================================================================
// The voice tracker's minute write runs only while the socket is live. Between a drop and its resume the map is frozen, and the stale
// sweep (markGatewayStale) may have deleted the rows: writing the map back would put people the worker cannot see into the table that
// moves and the cut now read. The resume writes it whole again.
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

const ORG = '11111111-1111-4111-8111-111111111111';
const GUILD = '200000000000000002';
const NET_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const C1 = '400000000000000001';
const U1 = '500000000000000001';

const deps = {
    readBindings: (org: string) => store.readVoiceBindings(org),
    resolveMembers: (org: string, ids: readonly string[]) => store.resolveVoiceMembers(org, ids),
    writeRows: (org: string, rows: readonly import('../lib/discordGateway/voiceState').VoiceRow[]) => store.writeVoiceRows(org, rows),
    clearRows: (org: string) => store.clearVoiceRows(org),
};

beforeEach(() => {
    vi.useFakeTimers();
    h.db.tables = {
        comms_nets: [{ id: NET_A, organization_id: ORG, carrier: 'discord_voice', discord_channel_id: C1 }],
        users: [{ id: 5, organization_id: ORG, discord_id: U1, deleted_at: null, departed_at: null }],
        comms_discord_voice: [],
        comms_discord_links: [],
    };
    h.db.calls.length = 0;
});
afterEach(() => { vi.useRealTimers(); });

describe('the voice minute while the socket is down', () => {
    it('writes nothing back after the stale the rows, and writes again once live', async () => {
        let up = true;
        const tracker = createVoiceTracker(deps);
        const hooks = tracker.hooks(ORG, undefined, () => up);
        await hooks.onSession('fresh', null);
        await hooks.onDispatch({ name: 'GUILD_CREATE', session: 'fresh', data: { id: GUILD, voice_states: [{ user_id: U1, channel_id: C1 }] } });
        await vi.advanceTimersByTimeAsync(VOICE_FLUSH_MS);
        expect(h.db.tables.comms_discord_voice).toHaveLength(1);

        up = false;
        h.db.tables.comms_discord_voice = [];
        hooks.rowsTouched();
        await vi.advanceTimersByTimeAsync(BINDINGS_EVERY_MS * 3);
        expect(h.db.tables.comms_discord_voice).toEqual([]);

        up = true;
        await vi.advanceTimersByTimeAsync(BINDINGS_EVERY_MS);
        expect(h.db.tables.comms_discord_voice).toHaveLength(1);
    });

    it('hooks with no liveness told keep the minute as it was', async () => {
        const tracker = createVoiceTracker(deps);
        const hooks = tracker.hooks(ORG);
        await hooks.onSession('fresh', null);
        await hooks.onDispatch({ name: 'GUILD_CREATE', session: 'fresh', data: { id: GUILD, voice_states: [{ user_id: U1, channel_id: C1 }] } });
        await vi.advanceTimersByTimeAsync(VOICE_FLUSH_MS);
        h.db.tables.comms_discord_voice = [];
        hooks.rowsTouched();
        await vi.advanceTimersByTimeAsync(BINDINGS_EVERY_MS);
        expect(h.db.tables.comms_discord_voice).toHaveLength(1);
    });
});

// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// =============================================================================
// The stale mark is sent while it has something to change, and not every minute after. The real supervisor and socket on the fake
// gateway, the real store's link writers over the in-memory PostgREST stand-in.
//   - token_rejected is marked once: one UPDATE and one DELETE on the first sweep, then nothing a minute (before: two a minute);
//   - a link marked stale from live is marked once;
//   - sent again once after a write of the org's voice rows, a socket opened for it, or a takeover of the lease, and at the latest every
//     STALE_REMARK_EVERY_MS whatever (a write nobody told of: another holder's that landed late, a hand-made row);
//   - the hooks are told (rowsTouched) when a mark lands under a socket held here, and when the row is written afresh.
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
const { createGatewaySupervisor, STALE_MS, STALE_REMARK_EVERY_MS } = await import('../lib/discordGateway/supervisor');
const { STALE_MARKED_STATES, staleMarkMoves } = await import('../lib/discordGateway/linkStates');
const { FakeGateway } = await import('./helpers/fakeGateway');
type Deps = import('../lib/discordGateway/supervisor').SupervisorDeps;
type Hooks = import('../lib/discordGateway/socket').GatewayHooks;

const ORG = '11111111-1111-4111-8111-111111111111';
const ORG_B = '22222222-2222-4222-8222-222222222222';
const APP = '100000000000000001';
const GUILD = '200000000000000002';
const OTHER_GUILD = '200000000000000003';
const NET = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ALL_STATES = ['connecting', 'live', 'unavailable', 'token_rejected', 'url_lost'] as const;

const lease = { holder: null as string | null, until: 0 };
/** Every stale mark the supervisor sent (the real markGatewayStale behind it), by its org ids. */
const marksSent: string[][] = [];
let gw: InstanceType<typeof FakeGateway>;

const linkOf = (org: string, state: string, heartbeatAgoMs: number | null = 5 * 60_000): Record<string, unknown> => ({
    organization_id: org, enabled: true, application_id: APP, guild_id: GUILD, state,
    last_heartbeat_at: heartbeatAgoMs === null ? null : new Date(Date.now() - heartbeatAgoMs).toISOString(),
    told_lost_at: '2026-11-17T09:00:00.000Z', updated_at: new Date(Date.now() - 10 * 60_000).toISOString(),
});
const voiceRow = (org: string) => ({ organization_id: org, discord_user_id: '500000000000000001', channel_id: '400000000000000001', net_id: NET, user_id: null });

function depsFor(worker: string, extra: Partial<Deps> = {}): Deps {
    return {
        holdLease: async () => {
            const now = Date.now();
            if (lease.holder === worker || lease.until <= now) { lease.holder = worker; lease.until = now + 90_000; return true; }
            return false;
        },
        releaseLease: async () => { if (lease.holder === worker) lease.until = Date.now(); },
        readSettings: async () => ({ settings: {}, fresh: true }),
        listLinks: () => store.listEnabledGatewayLinks(),
        stampHeartbeats: (ids, at) => store.stampGatewayHeartbeats(ids, at),
        writeState: (org, patch, at) => store.writeGatewayState(org, patch, at),
        enterFault: (org, state, at, code) => store.enterGatewayFault(org, state, at, code ?? null),
        markStale: (ids) => { marksSent.push([...ids]); return store.markGatewayStale(ids); },
        markUnseen: (ids) => store.markGatewayUnseen(ids),
        claimLinkLost: (org, at) => store.claimLinkLost(org, at),
        notifyLinkLost: async () => undefined,
        readToken: async () => 'tok',
        readApplication: async () => ({ ok: false, status: null }),
        interactionsAddress: () => null,
        hooksFor: () => undefined,
        openSocket: gw.openSocket,
        fetch: gw.fetch,
        now: () => Date.now(),
        random: () => 0.5,
        ...extra,
    };
}

/** What one tick sent: stale marks, voice-row DELETEs, and every statement. */
async function tickMeasured(s: ReturnType<typeof createGatewaySupervisor>) {
    const from = h.db.calls.length;
    const marksFrom = marksSent.length;
    await s.tick();
    const calls = h.db.calls.slice(from);
    return {
        marks: marksSent.length - marksFrom,
        deletes: calls.filter((c) => c.table === 'comms_discord_voice' && c.verb === 'delete').length,
        all: calls.length,
    };
}

const minute = () => vi.advanceTimersByTimeAsync(60_000);

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-17T10:00:00Z'));
    lease.holder = null;
    lease.until = 0;
    gw = new FakeGateway();
    h.db.tables = { comms_nets: [], users: [], comms_discord_voice: [], comms_discord_links: [] };
    h.db.calls.length = 0;
    marksSent.length = 0;
});
afterEach(() => { vi.useRealTimers(); });

describe('one definition for the mark and the sweep (parity)', () => {
    it('markGatewayStale moves exactly the states staleMarkMoves names; every other state stays, and every org\'s rows go', async () => {
        const orgs = ALL_STATES.map((_, i) => `${String(i + 1).repeat(8)}-0000-4000-8000-000000000000`);
        h.db.tables.comms_discord_links = ALL_STATES.map((state, i) => linkOf(orgs[i], state));
        h.db.tables.comms_discord_voice = orgs.map(voiceRow);
        await store.markGatewayStale(orgs);
        for (const [i, state] of ALL_STATES.entries()) {
            const after = h.db.tables.comms_discord_links.find((r) => r.organization_id === orgs[i])?.state;
            expect(after === 'unavailable' && state !== 'unavailable').toBe(staleMarkMoves(state));
        }
        expect(ALL_STATES.filter(staleMarkMoves)).toEqual([...STALE_MARKED_STATES]);
        expect(h.db.tables.comms_discord_voice).toEqual([]);
    });

    it('the job sends the mark again for exactly the listed states staleMarkMoves names (the mark changing nothing here)', async () => {
        const orgs = ALL_STATES.map((_, i) => `${String(i + 1).repeat(8)}-0000-4000-8000-000000000000`);
        h.db.tables.comms_discord_links = ALL_STATES.map((state, i) => linkOf(orgs[i], state));
        gw.answerIdentify = false;
        const marked: string[][] = [];
        // A mark that moves nothing: what decides a second sending is the listed state alone.
        const s = createGatewaySupervisor(depsFor('one', { markStale: async (ids) => { marked.push([...ids].sort()); } }));
        await s.tick();
        for (let i = 0; i < 5; i++) { await minute(); await s.tick(); }
        // Every link went stale (the one never opened at once, the rest once their 90 s of opening were past) and was marked; after
        // that, only a link in a state the mark moves is marked again.
        for (const [i, state] of ALL_STATES.entries()) {
            const times = marked.filter((ids) => ids.includes(orgs[i])).length;
            if (staleMarkMoves(state)) expect(times).toBeGreaterThanOrEqual(2);
            else expect(times).toBe(1);
        }
        await s.shutdown();
    });
});

describe('token_rejected is marked once', () => {
    it('one UPDATE and one DELETE on the first sweep, then nothing a minute: 3, then the list after its own write and every 5 minutes', async () => {
        h.db.tables.comms_discord_links = [linkOf(ORG, 'token_rejected')];
        h.db.tables.comms_discord_voice = [voiceRow(ORG)];
        const s = createGatewaySupervisor(depsFor('one'));
        const first = await tickMeasured(s);
        // The list, the UPDATE (a no-op here), the DELETE.
        expect(first).toEqual({ marks: 1, deletes: 1, all: 3 });
        expect(h.db.tables.comms_discord_voice).toEqual([]);
        expect(h.db.tables.comms_discord_links[0].state).toBe('token_rejected');
        // Ten idle minutes: the list once the minute after the mark (this process's own write makes its listing old) and once five
        // minutes on; nothing else.
        const idle: number[] = [];
        for (let i = 0; i < 10; i++) {
            await minute();
            const t = await tickMeasured(s);
            expect(t).toMatchObject({ marks: 0, deletes: 0 });
            idle.push(t.all);
        }
        expect(idle).toEqual([1, 0, 0, 0, 0, 1, 0, 0, 0, 0]);
        expect(gw.sockets).toHaveLength(0);
        await s.shutdown();
    });

    it('a link marked stale from live is marked once: live to unavailable, its rows gone, then nothing', async () => {
        h.db.tables.comms_discord_links = [linkOf(ORG, 'live')];
        h.db.tables.comms_discord_voice = [voiceRow(ORG)];
        gw.answerIdentify = false;
        const s = createGatewaySupervisor(depsFor('one'));
        await s.tick();
        await minute();
        expect(await tickMeasured(s)).toMatchObject({ marks: 0, deletes: 0 }); // 60 s since its socket was opened: not yet
        await minute();
        expect(await tickMeasured(s)).toMatchObject({ marks: 1, deletes: 1 });
        expect(h.db.tables.comms_discord_links[0].state).toBe('unavailable');
        expect(h.db.tables.comms_discord_voice).toEqual([]);
        for (let i = 0; i < 5; i++) { await minute(); expect(await tickMeasured(s)).toMatchObject({ marks: 0, deletes: 0 }); }
        await s.shutdown();
    });
});

describe('the memo is forgotten by what can put rows back', () => {
    it('a write of the org\'s voice rows: marked again once', async () => {
        h.db.tables.comms_discord_links = [linkOf(ORG, 'unavailable')];
        gw.answerIdentify = false;
        let onRows: (() => void) | undefined;
        const s = createGatewaySupervisor(depsFor('one', { hooksFor: (_org, _sight, _up, rows) => { onRows = rows; return {}; } }));
        await s.tick();
        await minute(); await s.tick();
        await minute();
        expect(await tickMeasured(s)).toMatchObject({ marks: 1, deletes: 1 });
        await minute();
        expect(await tickMeasured(s)).toMatchObject({ marks: 0, deletes: 0 });
        // A write of the rows (a write still out when the socket dropped, say) lands: they may be back.
        h.db.tables.comms_discord_voice = [voiceRow(ORG)];
        onRows?.();
        await minute();
        expect(await tickMeasured(s)).toMatchObject({ marks: 1, deletes: 1 });
        expect(h.db.tables.comms_discord_voice).toEqual([]);
        await minute();
        expect(await tickMeasured(s)).toMatchObject({ marks: 0, deletes: 0 });
        await s.shutdown();
    });

    it('a socket opened for the org (here, the link moved to another guild): marked again once its 90 s are past', async () => {
        h.db.tables.comms_discord_links = [linkOf(ORG, 'unavailable')];
        gw.answerIdentify = false;
        const s = createGatewaySupervisor(depsFor('one'));
        await s.tick();
        await minute(); await s.tick();
        await minute();
        expect(await tickMeasured(s)).toMatchObject({ marks: 1 });
        await minute();
        expect(await tickMeasured(s)).toMatchObject({ marks: 0 });
        h.db.tables.comms_discord_links[0].guild_id = OTHER_GUILD;
        await minute();
        expect(await tickMeasured(s)).toMatchObject({ marks: 0 }); // reopened: inside its 90 s
        await vi.advanceTimersByTimeAsync(5_000);
        await minute();
        expect(await tickMeasured(s)).toMatchObject({ marks: 0 });
        await minute();
        expect(await tickMeasured(s)).toMatchObject({ marks: 1, deletes: 1 });
        await minute();
        expect(await tickMeasured(s)).toMatchObject({ marks: 0 });
        await s.shutdown();
    });

    it('a takeover: the lease held elsewhere for a while, then back here, marks once again', async () => {
        h.db.tables.comms_discord_links = [linkOf(ORG, 'token_rejected')];
        const s = createGatewaySupervisor(depsFor('one'));
        expect(await tickMeasured(s)).toMatchObject({ marks: 1, deletes: 1 });
        await minute();
        expect(await tickMeasured(s)).toMatchObject({ marks: 0, deletes: 0 });
        lease.holder = 'two';
        lease.until = Date.now() + 90_000;
        await minute();
        expect(await tickMeasured(s)).toEqual({ marks: 0, deletes: 0, all: 0 }); // not held: nothing read or written
        // Another holder may have written the rows meanwhile.
        h.db.tables.comms_discord_voice = [voiceRow(ORG)];
        await vi.advanceTimersByTimeAsync(STALE_MS);
        expect(await tickMeasured(s)).toMatchObject({ marks: 1, deletes: 1 });
        expect(h.db.tables.comms_discord_voice).toEqual([]);
        await minute();
        expect(await tickMeasured(s)).toMatchObject({ marks: 0, deletes: 0 });
        await s.shutdown();
    });

    it('the backstop: a row nobody told of is gone within STALE_REMARK_EVERY_MS, and an hour sends the mark four times, not sixty', async () => {
        expect(STALE_REMARK_EVERY_MS).toBe(15 * 60_000);
        h.db.tables.comms_discord_links = [linkOf(ORG, 'token_rejected')];
        const s = createGatewaySupervisor(depsFor('one'));
        expect(await tickMeasured(s)).toMatchObject({ marks: 1, deletes: 1 });
        // Another holder's write that landed late, or a hand-made row: nothing here is told of it.
        h.db.tables.comms_discord_voice = [voiceRow(ORG)];
        let marks = 1;
        let statements = 0;
        for (let i = 1; i < 60; i++) {
            await minute();
            const t = await tickMeasured(s);
            marks += t.marks;
            statements += t.all;
            if (i === 14) expect(h.db.tables.comms_discord_voice).toHaveLength(1);
            if (i === 15) expect(t).toMatchObject({ marks: 1, deletes: 1 });
        }
        expect(h.db.tables.comms_discord_voice).toEqual([]);
        expect(marks).toBe(4);
        // 59 idle ticks: the list every 5 minutes and the minute after each mark (12), and three backstops, each the list read again
        // before it marks, the UPDATE and the DELETE (9): 21.
        expect(statements).toBe(21);
        await s.shutdown();
    });

    it('a failed mark is sent again next minute', async () => {
        h.db.tables.comms_discord_links = [linkOf(ORG, 'token_rejected')];
        const s = createGatewaySupervisor(depsFor('one'));
        h.db.failing.add('comms_discord_voice');
        expect(await tickMeasured(s)).toMatchObject({ marks: 1, deletes: 1 });
        await minute();
        expect(await tickMeasured(s)).toMatchObject({ marks: 1, deletes: 1 });
        await minute();
        expect(await tickMeasured(s)).toMatchObject({ marks: 0, deletes: 0 });
        await s.shutdown();
    });

    it('one org\'s memo is its own: a write of one org\'s rows sends the mark for that org alone', async () => {
        h.db.tables.comms_discord_links = [linkOf(ORG, 'unavailable'), linkOf(ORG_B, 'unavailable')];
        gw.answerIdentify = false;
        const onRows = new Map<string, () => void>();
        const marked: string[][] = [];
        const s = createGatewaySupervisor(depsFor('one', {
            hooksFor: (org, _sight, _up, rows) => { if (rows) onRows.set(org, rows); return {}; },
            markStale: async (ids) => { marked.push([...ids].sort()); await store.markGatewayStale(ids); },
        }));
        await s.tick();
        for (let i = 0; i < 3; i++) { await minute(); await s.tick(); }
        expect(marked).toEqual([[ORG, ORG_B]]);
        onRows.get(ORG_B)?.();
        await minute(); await s.tick();
        expect(marked).toEqual([[ORG, ORG_B], [ORG_B]]);
        await s.shutdown();
    });
});

describe('the voice tracker is told when its rows may have changed under it', () => {
    it('a mark landing under a socket held here, and a row written afresh (Turn on, Check again), tell rowsTouched', async () => {
        h.db.tables.comms_discord_links = [linkOf(ORG, 'live')];
        gw.answerIdentify = false;
        const touched: number[] = [];
        const hooks: Hooks = { rowsTouched: () => { touched.push(Date.now()); } };
        const s = createGatewaySupervisor(depsFor('one', { hooksFor: () => hooks }));
        await s.tick();
        await minute(); await s.tick();
        expect(touched).toHaveLength(0);
        await minute(); await s.tick(); // the stale mark
        expect(touched).toHaveLength(1);
        await minute(); await s.tick(); // memo: nothing sent, nothing told
        expect(touched).toHaveLength(1);
        h.db.tables.comms_discord_links[0].updated_at = new Date().toISOString(); // Check again
        await minute(); await s.tick();
        expect(touched).toHaveLength(2);
        await minute(); await s.tick();
        expect(touched).toHaveLength(2);
        await s.shutdown();
    });
});

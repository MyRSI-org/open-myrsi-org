// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// =============================================================================
// Wave 5: the gateway lists its links every 5 minutes, not every minute, unless poked
// =============================================================================
// The supervisor listed every enabled link every minute (1,436 listings a day for one live link). Now a listing is acted on for
// LINK_RELIST_MS (5 minutes); the next tick lists again at once when this server wrote a link row (Turn on, Check again, Turn off, a
// setting, an org deleted: registry.ts pokeGatewayLinks), when this process wrote one itself (a state, a fault, a stale mark, an unseen
// mark, a lost claim), on taking the lease, after a failed listing, and when the switch turns on. The heartbeat is still stamped every
// minute. The stale mark and the link-lost notice act only on a listing read in their own tick: a held listing that would send either
// is listed again first, so an old heartbeat never marks a fresh link unavailable.
//
// The real supervisor and socket on the fake gateway, the real store over the in-memory PostgREST stand-in.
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
const { createGatewaySupervisor, LINK_RELIST_MS, STALE_MS } = await import('../lib/discordGateway/supervisor');
const { setGatewayLinksPoker, pokeGatewayLinks } = await import('../lib/discordGateway/registry');
const { FakeGateway } = await import('./helpers/fakeGateway');
type Deps = import('../lib/discordGateway/supervisor').SupervisorDeps;

const ORG = '11111111-1111-4111-8111-111111111111';
const ORG_B = '22222222-2222-4222-8222-222222222222';
const APP = '100000000000000001';
const GUILD = '200000000000000002';

const lease = { holder: null as string | null, until: 0 };
/** What the supervisor did, in order: each listing, mark and lost claim. */
const events: string[] = [];
let gw: InstanceType<typeof FakeGateway>;

const linkOf = (org: string, state: string, over: Record<string, unknown> = {}): Record<string, unknown> => ({
    organization_id: org, enabled: true, application_id: APP, guild_id: GUILD, state,
    last_heartbeat_at: new Date(Date.now() - 5 * 60_000).toISOString(),
    told_lost_at: '2026-11-17T09:00:00.000Z', updated_at: new Date(Date.now() - 10 * 60_000).toISOString(), ...over,
});
const row = (org: string) => h.db.tables.comms_discord_links.find((r) => r.organization_id === org) as Record<string, unknown>;

function depsFor(worker: string, extra: Partial<Deps> = {}): Deps {
    return {
        holdLease: async () => {
            const now = Date.now();
            if (lease.holder === worker || lease.until <= now) { lease.holder = worker; lease.until = now + 90_000; return true; }
            return false;
        },
        releaseLease: async () => { if (lease.holder === worker) lease.until = Date.now(); },
        readSettings: async () => ({ settings: {}, fresh: true }),
        listLinks: async () => { events.push('list'); return store.listEnabledGatewayLinks(); },
        stampHeartbeats: (ids, at) => store.stampGatewayHeartbeats(ids, at),
        writeState: (org, patch, at) => store.writeGatewayState(org, patch, at),
        enterFault: (org, state, at, code) => store.enterGatewayFault(org, state, at, code ?? null),
        markStale: (ids) => { events.push(`mark ${[...ids].sort().join(',')}`); return store.markGatewayStale(ids); },
        markUnseen: (ids) => store.markGatewayUnseen(ids),
        claimLinkLost: (org, at) => { events.push(`claim ${org}`); return store.claimLinkLost(org, at); },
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

const minute = () => vi.advanceTimersByTimeAsync(60_000);
const listings = () => h.db.calls.filter((c) => c.table === 'comms_discord_links' && c.verb === 'select').length;

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-17T10:00:00Z'));
    lease.holder = null;
    lease.until = 0;
    gw = new FakeGateway();
    h.db.tables = { comms_nets: [], users: [], comms_discord_voice: [], comms_discord_links: [] };
    h.db.calls.length = 0;
    events.length = 0;
});
afterEach(() => { setGatewayLinksPoker(null); vi.useRealTimers(); });

describe('an idle live link: the list every 5 minutes, the heartbeat every minute', () => {
    it('ten idle minutes cost 2 listings, was 10; ten heartbeats still', async () => {
        expect(LINK_RELIST_MS).toBe(5 * 60_000);
        h.db.tables.comms_discord_links = [linkOf(ORG, 'connecting')];
        const s = createGatewaySupervisor(depsFor('one'));
        // Settle: the socket opens and goes live (this process writes the row live, so the next tick lists again).
        await s.tick();
        await minute(); await s.tick();
        await minute(); await s.tick();
        expect(row(ORG).state).toBe('live');
        const from = listings();
        const beatsFrom = h.db.calls.filter((c) => c.table === 'comms_discord_links' && c.verb === 'update').length;
        for (let i = 0; i < 10; i++) { await minute(); await s.tick(); }
        expect(listings() - from).toBe(2);
        // Every minute's heartbeat, and nothing else written.
        expect(h.db.calls.filter((c) => c.table === 'comms_discord_links' && c.verb === 'update').length - beatsFrom).toBe(10);
        expect(Date.parse(String(row(ORG).last_heartbeat_at))).toBe(Date.now());
        await s.shutdown();
    });
});

describe('the stale mark acts only on a listing of its own tick', () => {
    it('a held listing whose heartbeat is old never marks a link the table shows fresh: it lists again first', async () => {
        // Discord unreachable here: the socket never goes live, so the link is not seen and, past its 90 s of opening, a candidate.
        gw.answerIdentify = false;
        h.db.tables.comms_discord_links = [linkOf(ORG, 'live', { last_heartbeat_at: new Date().toISOString() })];
        const s = createGatewaySupervisor(depsFor('one'));
        await s.tick();
        // A heartbeat this listing never sees, kept fresh in the table every minute (another holder's late writes, or a hand edit).
        for (let i = 0; i < 9; i++) {
            await minute();
            row(ORG).last_heartbeat_at = new Date().toISOString();
            await s.tick();
        }
        expect(events.filter((e) => e.startsWith('mark'))).toEqual([]);
        // Each tick past the opening grace whose held listing would have marked it listed again instead.
        expect(events.filter((e) => e === 'list').length).toBeGreaterThan(2);
        // The heartbeat stops: marked once it is STALE_MS old in the table, never sooner.
        const lastBeat = Date.now();
        let marked = -1;
        for (let i = 1; i <= 4 && marked < 0; i++) {
            await minute();
            await s.tick();
            if (events.some((e) => e.startsWith('mark'))) marked = Date.now() - lastBeat;
        }
        expect(marked).toBeGreaterThanOrEqual(STALE_MS);
        expect(marked).toBeLessThan(STALE_MS + 60_000);
        // Its listing was read in the marking tick, just before the mark.
        expect(events.slice(-2)).toEqual(['list', `mark ${ORG}`]);
        await s.shutdown();
    });
});

describe('the link-lost notice acts only on a listing of its own tick', () => {
    it('every claim follows a listing in the same tick', async () => {
        gw.answerIdentify = false;
        h.db.tables.comms_discord_links = [linkOf(ORG_B, 'unavailable', { told_lost_at: null, last_heartbeat_at: new Date(Date.now() - 3_600_000).toISOString() })];
        const s = createGatewaySupervisor(depsFor('one'));
        const ticks: string[][] = [];
        for (let i = 0; i < 18; i++) {
            const from = events.length;
            await s.tick();
            ticks.push(events.slice(from));
            await minute();
        }
        const claimed = ticks.filter((t) => t.some((e) => e.startsWith('claim')));
        expect(claimed).toHaveLength(1);
        expect(claimed[0][0]).toBe('list');
        expect(row(ORG_B).told_lost_at).not.toBeNull();
        await s.shutdown();
    });
});

describe('what lists again at the next tick', () => {
    it('this server\'s own write (registry.ts pokeGatewayLinks): Turn off is never undone by a held listing', async () => {
        h.db.tables.comms_discord_links = [linkOf(ORG, 'connecting')];
        const s = createGatewaySupervisor(depsFor('one'));
        setGatewayLinksPoker(() => s.linksChanged());
        await s.tick();
        await minute(); await s.tick();
        await minute(); await s.tick();
        expect(gw.open()).toHaveLength(1);
        // lib/commsBot/link.ts turnBotOff: the row off, this process's socket closed, the worker poked.
        Object.assign(row(ORG), { enabled: false, state: 'connecting', updated_at: new Date().toISOString() });
        s.closeOrg(ORG);
        pokeGatewayLinks();
        const from = listings();
        await minute(); await s.tick();
        expect(listings() - from).toBe(1);
        await minute(); await s.tick();
        expect(gw.open()).toHaveLength(0);
        expect(gw.sockets).toHaveLength(1);
        await s.shutdown();
    });

    it('Turn on on this server opens the socket at the next tick, as before', async () => {
        const s = createGatewaySupervisor(depsFor('one'));
        setGatewayLinksPoker(() => s.linksChanged());
        await s.tick();
        await minute(); await s.tick();
        expect(gw.sockets).toHaveLength(0);
        h.db.tables.comms_discord_links = [linkOf(ORG, 'connecting', { updated_at: new Date().toISOString() })];
        pokeGatewayLinks();
        await minute(); await s.tick();
        await vi.advanceTimersByTimeAsync(2_000);
        expect(gw.sockets).toHaveLength(1);
        await s.shutdown();
    });

    it('a failed listing lists again at the next tick', async () => {
        h.db.tables.comms_discord_links = [linkOf(ORG, 'token_rejected')];
        const s = createGatewaySupervisor(depsFor('one'));
        await s.tick();
        await minute(); await s.tick();
        await minute(); await s.tick();
        const from = listings();
        h.db.failing.add('comms_discord_links');
        await minute(); await s.tick();
        expect(listings() - from).toBe(0); // held: no listing was due
        // Due at five minutes: that listing fails, so the next tick lists again.
        for (let i = 0; i < 3; i++) { await minute(); await s.tick(); }
        const failedAt = listings();
        await minute(); await s.tick();
        expect(listings()).toBe(failedAt + 1);
        await s.shutdown();
    });

    it('taking the lease over lists again at once, whatever another process held', async () => {
        h.db.tables.comms_discord_links = [linkOf(ORG, 'token_rejected')];
        const one = createGatewaySupervisor(depsFor('one'));
        await one.tick();
        await one.shutdown();
        const two = createGatewaySupervisor(depsFor('two'));
        const from = listings();
        await two.tick();
        expect(listings() - from).toBe(1);
        await two.shutdown();
    });
});

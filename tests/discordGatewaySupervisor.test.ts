// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// =============================================================================
// The gateway supervisor: the held lease, the reconcile against the links, the platform switch and the close, the stagger, the one
// heartbeat statement, the stale mark, the identify budget, a fatal close, the 6-hourly URL read, Turn off and shutdown. The real
// supervisor and the real socket over a fake gateway (tests/helpers/fakeGateway.ts); the rows an in-memory table.
// =============================================================================

import { createGatewaySupervisor, gatewaySwitchOn, LEASE_TRUST_MS, STALE_MS, type SupervisorDeps } from '../lib/discordGateway/supervisor';
import { closeGatewayFor, setGatewayCloser } from '../lib/discordGateway/registry';
import type { GatewayLink } from '../lib/db/mappers';
import type { GatewayStatePatch } from '../lib/db/commsDiscord';
import { FakeGateway } from './helpers/fakeGateway';

const ORG_A = '11111111-1111-4111-8111-111111111111';
const ORG_B = '22222222-2222-4222-8222-222222222222';
const ORG_C = '33333333-3333-4333-8333-333333333333';
const APP = '100000000000000001';
const GUILD = '200000000000000002';
const ours = (org: string) => `https://myrsi.org/api/discord/interactions/${org}`;

interface World {
    gw: FakeGateway;
    links: Map<string, GatewayLink>;
    lease: { holder: string | null; until: number; fail: boolean };
    settings: Record<string, unknown>;
    settingsFresh: boolean;
    linksFail: boolean;
    appUrl: string | null;
    calls: {
        holds: number; stamps: string[][]; states: Array<[string, GatewayStatePatch]>; faults: Array<[string, string, number | null | undefined]>;
        stale: string[][]; unseen: string[][]; claims: string[]; notices: Array<[string, string]>; releases: number; appReads: number;
    };
}

let w: World;

function link(org: string, extra: Partial<GatewayLink> = {}): GatewayLink {
    return { organizationId: org, applicationId: APP, guildId: GUILD, state: 'connecting', lastHeartbeatAt: null, toldLostAt: null, updatedAt: new Date(Date.now() - 10 * 60_000).toISOString(), ...extra };
}

function depsFor(worker: string, extra: Partial<SupervisorDeps> = {}): SupervisorDeps {
    return {
        holdLease: async () => {
            w.calls.holds++;
            if (w.lease.fail) throw new Error('lease layer down');
            const now = Date.now();
            if (w.lease.holder === worker || w.lease.until <= now) { w.lease.holder = worker; w.lease.until = now + 90_000; return true; }
            return false;
        },
        releaseLease: async () => { w.calls.releases++; if (w.lease.holder === worker) w.lease.until = Date.now(); },
        readSettings: async () => ({ settings: w.settings, fresh: w.settingsFresh }),
        listLinks: async () => { if (w.linksFail) throw new Error('read failed'); return [...w.links.values()]; },
        stampHeartbeats: async (ids, at) => { w.calls.stamps.push([...ids]); for (const id of ids) { const l = w.links.get(id); if (l) l.lastHeartbeatAt = at; } },
        writeState: async (org, patch) => { w.calls.states.push([org, patch]); const l = w.links.get(org); if (l && patch.state && ['connecting', 'live', 'unavailable'].includes(l.state)) { l.state = patch.state; if (patch.state === 'live') l.toldLostAt = null; } },
        enterFault: async (org, state, at, code) => {
            w.calls.faults.push([org, state, code]);
            const l = w.links.get(org);
            if (!l || !['connecting', 'live', 'unavailable'].includes(l.state)) return false;
            l.state = state; l.toldLostAt = at; return true;
        },
        markStale: async (ids) => { w.calls.stale.push([...ids]); },
        markUnseen: async (ids) => { w.calls.unseen.push([...ids]); for (const id of ids) { const l = w.links.get(id); if (l && ['connecting', 'live'].includes(l.state)) l.state = 'unavailable'; } },
        claimLinkLost: async (org, at) => { w.calls.claims.push(org); const l = w.links.get(org); if (!l || l.toldLostAt) return false; l.toldLostAt = at; return true; },
        notifyLinkLost: async (org, reason) => { w.calls.notices.push([org, reason]); },
        readToken: async () => 'tok',
        readApplication: async () => { w.calls.appReads++; return { ok: true, value: { id: APP, interactionsUrl: w.appUrl } }; },
        interactionsAddress: (org) => ours(org),
        hooksFor: () => undefined,
        openSocket: w.gw.openSocket,
        fetch: w.gw.fetch,
        now: () => Date.now(),
        random: () => 0.5,
        ...extra,
    };
}

const settle = () => vi.advanceTimersByTimeAsync(0);
async function run(ms: number) { await vi.advanceTimersByTimeAsync(ms); }
const liveOrgs = (s: ReturnType<typeof createGatewaySupervisor>) => s.snapshot().sockets.filter((x) => x.status.phase === 'live').map((x) => x.organizationId).sort();

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-17T10:00:00Z'));
    w = {
        gw: new FakeGateway(),
        links: new Map(),
        lease: { holder: null, until: 0, fail: false },
        settings: {},
        settingsFresh: true,
        linksFail: false,
        appUrl: null,
        calls: { holds: 0, stamps: [], states: [], faults: [], stale: [], unseen: [], claims: [], notices: [], releases: 0, appReads: 0 },
    };
    w.appUrl = null;
});
afterEach(() => { setGatewayCloser(null); vi.useRealTimers(); });

describe('the held lease', () => {
    it('two workers: one holds every socket, the other none', async () => {
        w.links.set(ORG_A, link(ORG_A));
        w.links.set(ORG_B, link(ORG_B));
        const one = createGatewaySupervisor(depsFor('one'));
        const two = createGatewaySupervisor(depsFor('two'));
        await one.tick();
        await two.tick();
        await run(3_000);
        expect(liveOrgs(one)).toEqual([ORG_A, ORG_B]);
        expect(two.snapshot()).toMatchObject({ holding: false, sockets: [] });
        expect(w.gw.sockets).toHaveLength(2);
        await one.shutdown();
        await two.shutdown();
    });

    it('a lost lease closes every socket', async () => {
        w.links.set(ORG_A, link(ORG_A));
        const s = createGatewaySupervisor(depsFor('one'));
        await s.tick();
        await run(2_000);
        expect(liveOrgs(s)).toEqual([ORG_A]);
        w.lease.holder = 'other';
        w.lease.until = Date.now() + 90_000;
        await s.tick();
        expect(s.snapshot()).toMatchObject({ holding: false, sockets: [] });
        expect(w.gw.open()).toHaveLength(0);
        expect(w.gw.sockets[0].closedWith).toBe(1000);
        // Another holder may be writing: this process writes nothing on its way out.
        expect(w.calls.unseen).toEqual([]);
    });

    it('an unreadable lease closes every socket (fail closed)', async () => {
        w.links.set(ORG_A, link(ORG_A));
        const s = createGatewaySupervisor(depsFor('one'));
        await s.tick();
        await run(2_000);
        w.lease.fail = true;
        await s.tick();
        expect(s.snapshot().sockets).toHaveLength(0);
        expect(w.gw.open()).toHaveLength(0);
    });

    it('a lease not renewed in time closes every socket on its own, before another worker may take it', async () => {
        w.links.set(ORG_A, link(ORG_A));
        const s = createGatewaySupervisor(depsFor('one'));
        await s.tick();
        await run(2_000);
        expect(w.gw.open()).toHaveLength(1);
        await run(78_000); // no tick for 80 s: the 90 s lease is nearly out
        expect(w.gw.open()).toHaveLength(0);
        expect(s.snapshot().holding).toBe(false);
    });

    it('the watchdog counts from the ASK: a renewal answered 30 s late leaves 50 s, not 80', async () => {
        w.links.set(ORG_A, link(ORG_A));
        const base = depsFor('one');
        let slow = false;
        const s = createGatewaySupervisor({ ...base, holdLease: async (job, secs) => { const held = await base.holdLease(job, secs); if (slow) vi.setSystemTime(Date.now() + 30_000); return held; } });
        await s.tick();
        await run(2_000);
        expect(w.gw.open()).toHaveLength(1);
        slow = true;
        await s.tick();
        expect(s.snapshot().holding).toBe(true);
        await run(LEASE_TRUST_MS - 30_000);
        expect(w.gw.open()).toHaveLength(0);
        expect(s.snapshot().holding).toBe(false);
    });

    it('a renewal answered past the trust window holds nothing: every socket closes, none opens (never two holders)', async () => {
        w.links.set(ORG_A, link(ORG_A));
        const base = depsFor('one');
        let late = false;
        const s = createGatewaySupervisor({ ...base, holdLease: async (job, secs) => { const held = await base.holdLease(job, secs); if (late) vi.setSystemTime(Date.now() + LEASE_TRUST_MS); return held; } });
        await s.tick();
        await run(2_000);
        const stamped = w.calls.stamps.length;
        const opened = w.gw.sockets.length;
        late = true;
        await s.tick();
        // Nothing of that tick was written or opened: the late answer stopped it before the links were read.
        expect(w.calls.stamps.length).toBe(stamped);
        expect(w.gw.sockets.length).toBe(opened);
        await run(3_000);
        expect(s.snapshot()).toMatchObject({ holding: false, sockets: [] });
        expect(w.gw.open()).toHaveLength(0);
        expect(w.calls.unseen).toEqual([]);
    });

    it('a tick already out when the watchdog fires writes nothing after it: no reconcile, no heartbeat, no stale sweep', async () => {
        // Not opened here (a fatal stop's link), its heartbeat 5 minutes old: a tick that went on would mark it stale.
        w.links.set(ORG_A, link(ORG_A, { state: 'token_rejected', lastHeartbeatAt: new Date(Date.now() - 5 * 60_000).toISOString() }));
        const base = depsFor('one');
        let release: (() => void) | null = null;
        const s = createGatewaySupervisor({ ...base, listLinks: async () => { if (release === null) await new Promise<void>((r) => { release = r; }); return base.listLinks(); } });
        const t = s.tick();
        await settle();
        await run(LEASE_TRUST_MS);
        expect(s.snapshot().holding).toBe(false);
        (release as unknown as () => void)();
        await t;
        await run(3_000);
        expect(w.gw.sockets).toHaveLength(0);
        expect(w.calls.stale).toEqual([]);
        expect(w.calls.stamps).toEqual([]);
    });

    it('a tick after shutdown does nothing: no lease taken, no socket opened', async () => {
        w.links.set(ORG_A, link(ORG_A));
        const s = createGatewaySupervisor(depsFor('one'));
        await s.shutdown();
        const holds = w.calls.holds;
        await s.tick();
        await run(3_000);
        expect(w.calls.holds).toBe(holds);
        expect(w.gw.sockets).toHaveLength(0);
        expect(s.snapshot().holding).toBe(false);
    });

    it('shutdown while the lease is being asked: the lease just taken is given back and nothing opens', async () => {
        w.links.set(ORG_A, link(ORG_A));
        const base = depsFor('one');
        let answer: ((v: boolean) => void) | null = null;
        const s = createGatewaySupervisor({ ...base, holdLease: (job, secs) => new Promise<boolean>((r) => { answer = (v) => { void base.holdLease(job, secs).then(() => r(v)); }; }) });
        const t = s.tick();
        await settle();
        await s.shutdown();
        (answer as unknown as (v: boolean) => void)(true);
        await t;
        await run(3_000);
        expect(w.gw.sockets).toHaveLength(0);
        expect(w.calls.releases).toBe(1);
        expect(s.snapshot().holding).toBe(false);
    });

    it('shutdown closes every socket and gives the lease back', async () => {
        w.links.set(ORG_A, link(ORG_A));
        const s = createGatewaySupervisor(depsFor('one'));
        await s.tick();
        await run(2_000);
        await s.shutdown();
        expect(w.gw.open()).toHaveLength(0);
        expect(w.calls.unseen).toEqual([[ORG_A]]);
        expect(w.calls.releases).toBe(1);
        const next = createGatewaySupervisor(depsFor('two'));
        await next.tick();
        expect(next.snapshot().holding).toBe(true);
        await next.shutdown();
    });
});

describe('the reconcile', () => {
    it('only enabled links get a socket; a link gone (Turn off elsewhere) closes on the next tick', async () => {
        w.links.set(ORG_A, link(ORG_A));
        w.links.set(ORG_B, link(ORG_B));
        const s = createGatewaySupervisor(depsFor('one'));
        await s.tick();
        await run(3_000);
        expect(liveOrgs(s)).toEqual([ORG_A, ORG_B]);
        w.links.delete(ORG_B);
        await s.tick();
        expect(liveOrgs(s)).toEqual([ORG_A]);
        await s.shutdown();
    });

    it('Turn off in this process closes that org\'s socket at once (registry)', async () => {
        w.links.set(ORG_A, link(ORG_A));
        const s = createGatewaySupervisor(depsFor('one'));
        setGatewayCloser((org) => s.closeOrg(org));
        await s.tick();
        await run(2_000);
        closeGatewayFor(ORG_A);
        expect(s.snapshot().sockets).toHaveLength(0);
        expect(w.gw.open()).toHaveLength(0);
    });

    it('a link moved to another guild is closed and opened again', async () => {
        w.links.set(ORG_A, link(ORG_A));
        const s = createGatewaySupervisor(depsFor('one'));
        await s.tick();
        await run(2_000);
        w.links.set(ORG_A, link(ORG_A, { guildId: '200000000000000777' }));
        await s.tick();
        await run(2_000);
        expect(w.gw.sockets).toHaveLength(2);
        expect(w.gw.sockets[0].closedWith).toBe(1000);
        expect(liveOrgs(s)).toEqual([ORG_A]);
        await s.shutdown();
    });

    it('the close (maintenance) closes every socket and writes nothing, not even the lease', async () => {
        w.links.set(ORG_A, link(ORG_A));
        const s = createGatewaySupervisor(depsFor('one'));
        await s.tick();
        await run(2_000);
        const holdsBefore = w.calls.holds;
        const stampsBefore = w.calls.stamps.length;
        w.settings = { maintenance_mode: true };
        await s.tick();
        expect(w.gw.open()).toHaveLength(0);
        expect(w.calls.holds).toBe(holdsBefore);
        expect(w.calls.stamps.length).toBe(stampsBefore);
        expect(w.calls.stale).toHaveLength(0);
        expect(w.calls.unseen).toHaveLength(0);
    });

    it('the platform switch off closes every socket; absent or true is on', async () => {
        expect(gatewaySwitchOn({})).toBe(true);
        expect(gatewaySwitchOn({ discord_gateway_enabled: true })).toBe(true);
        expect(gatewaySwitchOn({ discord_gateway_enabled: false })).toBe(false);
        w.links.set(ORG_A, link(ORG_A));
        const s = createGatewaySupervisor(depsFor('one'));
        await s.tick();
        await run(2_000);
        w.settings = { discord_gateway_enabled: false };
        await s.tick();
        expect(w.gw.open()).toHaveLength(0);
        await run(60_000);
        await s.tick();
        expect(w.gw.sockets).toHaveLength(1);
        // Marked unseen before the socket closed: the board says Unavailable at once, not an empty channel.
        expect(w.calls.unseen).toEqual([[ORG_A]]);
        // Off is the operator's act, not a link lost: after 20 minutes nobody is told, but the rows read unavailable.
        for (let i = 0; i < 20; i++) { await run(60_000); await s.tick(); }
        expect(w.calls.notices).toEqual([]);
        expect(w.calls.stale.flat()).toContain(ORG_A);
        await s.shutdown();
    });

    it('a settings read that is not fresh (defaults, no switch key): off stays off, and nothing is opened on an unknown switch', async () => {
        w.links.set(ORG_A, link(ORG_A));
        const s = createGatewaySupervisor(depsFor('one'));
        // A process whose first read is degraded: the switch is not known, so nothing opens.
        w.settingsFresh = false;
        await s.tick();
        await run(3_000);
        expect(w.gw.sockets).toHaveLength(0);
        // A fresh read says off; a degraded one after it (the defaults carry no key) keeps it off.
        w.settingsFresh = true;
        w.settings = { discord_gateway_enabled: false };
        await run(57_000);
        await s.tick();
        w.settingsFresh = false;
        w.settings = {};
        for (let i = 0; i < 3; i++) { await run(60_000); await s.tick(); }
        expect(w.gw.sockets).toHaveLength(0);
        expect(w.gw.fetches).toHaveLength(0);
        // Fresh and on: open.
        w.settingsFresh = true;
        await run(60_000);
        await s.tick();
        await run(2_000);
        expect(liveOrgs(s)).toEqual([ORG_A]);
        // Not fresh again, after on: what is open stays, nothing new opens, nobody is told and no application is read.
        w.settingsFresh = false;
        w.links.set(ORG_B, link(ORG_B));
        const reads = w.calls.appReads;
        for (let i = 0; i < 20; i++) { await run(60_000); await s.tick(); }
        expect(liveOrgs(s)).toEqual([ORG_A]);
        expect(w.gw.sockets).toHaveLength(1);
        expect(w.calls.notices).toEqual([]);
        expect(w.calls.appReads).toBe(reads);
        await s.shutdown();
    });

    it('connects are staggered one a second', async () => {
        for (const org of [ORG_A, ORG_B, ORG_C]) w.links.set(org, link(org));
        const s = createGatewaySupervisor(depsFor('one'));
        await s.tick();
        await settle();
        expect(w.gw.sockets).toHaveLength(1);
        await run(999);
        expect(w.gw.sockets).toHaveLength(1);
        await run(1);
        expect(w.gw.sockets).toHaveLength(2);
        await run(1_000);
        expect(w.gw.sockets).toHaveLength(3);
        await s.shutdown();
    });

    it('a failed read of the links starts nothing new and closes nothing', async () => {
        w.links.set(ORG_A, link(ORG_A));
        const s = createGatewaySupervisor(depsFor('one'));
        await s.tick();
        await run(2_000);
        w.links.set(ORG_B, link(ORG_B));
        w.linksFail = true;
        await s.tick();
        await run(3_000);
        expect(liveOrgs(s)).toEqual([ORG_A]);
        await s.shutdown();
    });
});

describe('what is written', () => {
    it('one heartbeat statement a minute for every live socket, live written once', async () => {
        for (const org of [ORG_A, ORG_B, ORG_C]) w.links.set(org, link(org));
        const s = createGatewaySupervisor(depsFor('one'));
        await s.tick();
        await run(5_000);
        await s.tick();
        expect(w.calls.stamps.at(-1)?.sort()).toEqual([ORG_A, ORG_B, ORG_C]);
        const statesAfterFirst = w.calls.states.filter(([, p]) => p.state === 'live').length;
        expect(statesAfterFirst).toBe(3);
        await run(60_000);
        await s.tick();
        expect(w.calls.stamps).toHaveLength(2);
        expect(w.calls.states.filter(([, p]) => p.state === 'live')).toHaveLength(3);
        await s.shutdown();
    });

    it(`a link with no heartbeat for ${STALE_MS / 1000} s and no live socket here is marked stale; a live one never is`, async () => {
        w.links.set(ORG_A, link(ORG_A));
        w.links.set(ORG_B, link(ORG_B, { state: 'live', lastHeartbeatAt: new Date(Date.now() - 5 * 60_000).toISOString() }));
        const s = createGatewaySupervisor(depsFor('one'));
        await s.tick();
        await run(2_000);
        await s.tick();
        // Both connected now; stale goes to neither, because both are live here.
        expect(w.calls.stale.flat()).not.toContain(ORG_A);
        w.gw.answerIdentify = false;
        for (const ws of w.gw.open()) ws.hangUp(1006);
        await run(30_000);
        await s.tick();
        expect(w.calls.stale).toEqual([]); // dropped 30 s ago: not yet
        for (let i = 0; i < 3; i++) { await run(30_000); await s.tick(); }
        expect(w.calls.stale.at(-1)?.sort()).toEqual([ORG_A, ORG_B]);
        await s.shutdown();
    });

    it('a socket live here is never marked stale, even while its heartbeat cannot be written', async () => {
        w.links.set(ORG_A, link(ORG_A));
        const s = createGatewaySupervisor(depsFor('one', { stampHeartbeats: async () => { throw new Error('stampGatewayHeartbeats: 57014'); } }));
        await s.tick();
        await run(2_000);
        for (let i = 0; i < 4; i++) { await run(60_000); await s.tick(); }
        expect(liveOrgs(s)).toEqual([ORG_A]);
        expect(w.calls.stale.flat()).not.toContain(ORG_A);
        await s.shutdown();
    });

    it('a link just turned on is given 90 s before it reads stale', async () => {
        w.links.set(ORG_A, link(ORG_A, { updatedAt: new Date().toISOString() }));
        w.gw.answerIdentify = false;
        const s = createGatewaySupervisor(depsFor('one'));
        await s.tick();
        expect(w.calls.stale).toEqual([]);
        await s.shutdown();
    });
});

describe('the identify budget and a fatal close', () => {
    it('a spent budget stops the socket, reads unavailable, and is not tried again until Turn on writes the row', async () => {
        w.gw.remaining = 12;
        w.links.set(ORG_A, link(ORG_A));
        const s = createGatewaySupervisor(depsFor('one'));
        await s.tick();
        await run(2_000);
        expect(w.gw.sockets).toHaveLength(0);
        expect(w.calls.states).toContainEqual([ORG_A, { state: 'unavailable' }]);
        w.gw.remaining = 990;
        await run(60_000);
        await s.tick();
        await run(2_000);
        expect(w.gw.sockets).toHaveLength(0);
        expect(w.gw.fetches).toHaveLength(1);
        w.links.set(ORG_A, link(ORG_A, { updatedAt: new Date().toISOString() })); // Check again
        await s.tick();
        await run(2_000);
        expect(liveOrgs(s)).toEqual([ORG_A]);
        await s.shutdown();
    });

    it('a fatal close writes token_rejected and tells at once, once; the link is not opened again', async () => {
        w.links.set(ORG_A, link(ORG_A));
        const s = createGatewaySupervisor(depsFor('one'));
        await s.tick();
        await run(2_000);
        w.gw.sockets[0].hangUp(4004);
        await settle();
        expect(w.calls.faults).toEqual([[ORG_A, 'token_rejected', 4004]]);
        expect(w.calls.notices).toEqual([[ORG_A, 'token_rejected']]);
        for (let i = 0; i < 3; i++) { await run(60_000); await s.tick(); }
        expect(w.gw.sockets).toHaveLength(1);
        expect(w.calls.notices).toHaveLength(1);
        await s.shutdown();
    });
});

describe('the application read (url_lost)', () => {
    it('reads each link once in 6 h, staggered, and sets url_lost (told at once) when Discord no longer holds our address', async () => {
        w.links.set(ORG_A, link(ORG_A));
        w.appUrl = ours(ORG_A);
        const s = createGatewaySupervisor(depsFor('one'));
        await s.tick();
        expect(w.calls.appReads).toBe(0); // staggered: random 0.5 puts the first read 3 h out
        for (let i = 0; i < 179; i++) { await run(60_000); await s.tick(); }
        expect(w.calls.appReads).toBe(0);
        await run(60_000);
        await s.tick();
        expect(w.calls.appReads).toBe(1);
        expect(w.calls.notices).toEqual([]);
        w.appUrl = null; // the owner cleared it in the portal
        for (let i = 0; i < 360; i++) { await run(60_000); await s.tick(); }
        expect(w.calls.appReads).toBe(2);
        expect(w.calls.faults).toEqual([[ORG_A, 'url_lost', undefined]]);
        expect(w.calls.notices).toEqual([[ORG_A, 'url_lost']]);
        await s.shutdown();
    });
});

describe('BOT ride-alongs (bot B verify LOW 1, Security )', () => {
    it('the unseen mark failing at a stop: the sockets stop as released, so no deleted rows read as a live empty', async () => {
        w.links.set(ORG_A, link(ORG_A));
        const downs: string[] = [];
        const s = createGatewaySupervisor(depsFor('one', {
            markUnseen: async () => { throw new Error('markGatewayUnseen: 57014'); },
            hooksFor: () => ({ onDown: (why) => { downs.push(why); } }),
        }));
        await s.tick();
        await run(2_000);
        await s.shutdown();
        expect(downs).toEqual(['released']);
    });

    it('the mark landing: the stop is asked, and the rows go', async () => {
        w.links.set(ORG_A, link(ORG_A));
        const downs: string[] = [];
        const s = createGatewaySupervisor(depsFor('one', { hooksFor: () => ({ onDown: (why) => { downs.push(why); } }) }));
        await s.tick();
        await run(2_000);
        await s.shutdown();
        expect(downs).toEqual(['asked']);
    });

    it('the hooks are told whether the socket is live, so the voice minute writes nothing between a drop and its resume', async () => {
        w.links.set(ORG_A, link(ORG_A));
        let isUp: (() => boolean) | undefined;
        const s = createGatewaySupervisor(depsFor('one', { hooksFor: (_org, _sight, up) => { isUp = up; return {}; } }));
        await s.tick();
        await run(2_000);
        expect(isUp?.()).toBe(true);
        await s.shutdown();
        expect(isUp?.()).toBe(false);
    });
});

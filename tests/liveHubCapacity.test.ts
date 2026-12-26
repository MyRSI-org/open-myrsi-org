// @vitest-environment node
import { describe, it, expect, vi, afterEach } from 'vitest';
import { FakeSink, ORG_A, ORG_B, spec } from './helpers/liveSink';
import { LiveHub, LIVE_ADDRESS_ACROSS_ORGS } from '../lib/live/hub';
import { LIVE_CAPS } from '../lib/liveWire';
import { refreshLogLevel } from '../lib/log';

// =============================================================================
// The relay's caps keep room for members. A first Discord sign-in on any org makes a Client with no approval, and one Discord
// identity is one member row per org it joins, so the per-member cap alone let one person, or a few, take every stream of the
// process or of a victim org. Pins.
//   - one Discord identity holds at most LIVE_CAPS.perIdentity streams across every org (its own oldest makes way);
//   - Client streams have a share: clientsPerOrg in an org, clientsPerProcess in the process, past it a Client is refused;
//   - at the address, org or process cap a member's stream ends the OLDEST Client stream that cap counts (`replaced`) and is
//     refused, evicting nobody, only when that cap holds no Client stream; a Client is refused at a cap;
//   - a full process is logged as an error (counts only), at most once a minute;
//   - the door marks the stream: its Discord identity, and a Client by the Client role's id (an unplaced role counts as one).
// The finding's reproduction (417 orgs of Clients from 20 addresses take the process and a staff member of another org is
// refused 'process') is the first case: it is now open.
// =============================================================================

const orgN = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const discordIdOf = (n: number) => String(300000000000000000 + n);

afterEach(() => {
    process.env.LOG_LEVEL = 'silent';
    refreshLogLevel();
    vi.restoreAllMocks();
});

describe('Clients cannot take the process', () => {
    it('417 orgs of self-registered Clients from 20 addresses: a staff member of another org still opens', () => {
        const hub = new LiveHub();
        const refused: Record<string, number> = {};
        let open = 0;
        for (let o = 0; o < 417; o++) {
            for (let t = 0; t < 12; t++) {
                const r = hub.open(spec({
                    orgId: orgN(o), memberId: 100_000 + o, sessionIssuedAtMs: t, address: `198.51.100.${(o * 12 + t) % 20}`,
                    identity: discordIdOf(o % 42), client: true,
                }), new FakeSink());
                if (r.ok) open++;
                else refused[r.reason] = (refused[r.reason] ?? 0) + 1;
            }
        }
        expect(hub.size).toBeLessThanOrEqual(LIVE_CAPS.clientsPerProcess);
        expect(refused.process ?? 0).toBe(0);
        const staff = hub.open(spec({ orgId: orgN(9_999), memberId: 1, address: '203.0.113.9', staff: true, identity: discordIdOf(999) }), new FakeSink());
        expect(staff.ok).toBe(true);
        hub.resetForTests();
    });

    it('a process full of streams: a member\'s open ends the oldest Client stream; with none to end it is refused', () => {
        let now = 0;
        const hub = new LiveHub({ now: () => ++now });
        const clientSinks: FakeSink[] = [];
        for (let i = 0; i < LIVE_CAPS.clientsPerProcess; i++) {
            const s = new FakeSink();
            clientSinks.push(s);
            expect(hub.open(spec({ orgId: orgN(i % 50), memberId: 50_000 + i, address: `c${i}`, client: true }), s).ok).toBe(true);
        }
        for (let i = hub.size; i < LIVE_CAPS.perProcess; i++) {
            expect(hub.open(spec({ orgId: orgN(100 + (i % 9)), memberId: 10_000 + i, address: `m${i}` }), new FakeSink()).ok).toBe(true);
        }
        expect(hub.size).toBe(LIVE_CAPS.perProcess);

        expect(hub.open(spec({ orgId: ORG_B, memberId: 2, address: 'fresh', client: true }), new FakeSink())).toEqual({ ok: false, status: 503, reason: 'clients' });
        const member = new FakeSink();
        expect(hub.open(spec({ orgId: ORG_B, memberId: 3, address: 'fresh' }), member).ok).toBe(true);
        expect(member.begun).toBe(true);
        expect(clientSinks[0].controls().at(-1)).toEqual({ control: 'end', data: { reason: 'replaced' } });
        expect(clientSinks.slice(1).some(s => s.ended)).toBe(false);
        expect(hub.size).toBe(LIVE_CAPS.perProcess);
        hub.resetForTests();
    });

    it('a process full of members alone refuses the next with \'process\', evicts nobody, and logs it as an error once a minute', () => {
        const lines: string[] = [];
        process.env.LOG_LEVEL = 'error';
        refreshLogLevel();
        vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string | Uint8Array) => { lines.push(String(chunk)); return true; }) as typeof process.stderr.write);
        let now = 1_000;
        const hub = new LiveHub({ now: () => now });
        for (let i = 0; i < LIVE_CAPS.perProcess; i++) {
            hub.open(spec({ orgId: `${String(i % 9).repeat(8)}-0000-4000-8000-${String(i).padStart(12, '0')}`, memberId: 10_000 + i, address: `p${i}` }), new FakeSink());
        }
        for (let i = 0; i < 5; i++) {
            expect(hub.open(spec({ orgId: ORG_B, memberId: 2 + i, address: 'fresh' }), new FakeSink())).toEqual({ ok: false, status: 503, reason: 'process' });
        }
        expect(hub.size).toBe(LIVE_CAPS.perProcess);
        const full = () => lines.filter(l => l.includes('live relay at its process cap'));
        expect(full()).toHaveLength(1);
        expect(JSON.parse(full()[0])).toMatchObject({ level: 'error', streams: LIVE_CAPS.perProcess, clientStreams: 0, cap: LIVE_CAPS.perProcess });
        now += 60_001;
        hub.open(spec({ orgId: ORG_B, memberId: 9, address: 'fresh' }), new FakeSink());
        expect(full()).toHaveLength(2);
        hub.resetForTests();
    });
});

describe('an org\'s room for its members', () => {
    it('Clients get clientsPerOrg of an org; past it a Client is refused and a member still opens', () => {
        const hub = new LiveHub();
        for (let i = 0; i < LIVE_CAPS.clientsPerOrg; i++) {
            expect(hub.open(spec({ memberId: 1_000 + i, address: `a${i}`, client: true }), new FakeSink()).ok).toBe(true);
        }
        expect(hub.open(spec({ memberId: 9_000, address: 'b', client: true }), new FakeSink())).toEqual({ ok: false, status: 503, reason: 'clients' });
        // Another org's Clients have their own share.
        expect(hub.open(spec({ orgId: ORG_B, memberId: 9_001, address: 'b', client: true }), new FakeSink()).ok).toBe(true);
        expect(hub.open(spec({ memberId: 9_002, address: 'c' }), new FakeSink()).ok).toBe(true);
        hub.resetForTests();
    });

    it('84 accounts that join a victim org as Clients cannot shut its staff out: at the org cap a member ends the oldest Client', () => {
        let now = 0;
        const hub = new LiveHub({ now: () => ++now });
        const clients: FakeSink[] = [];
        for (let i = 0; i < LIVE_CAPS.clientsPerOrg; i++) {
            const s = new FakeSink();
            clients.push(s);
            hub.open(spec({ memberId: 1_000 + i, address: `x${i % 42}`, identity: discordIdOf(i % 84), client: true }), s);
        }
        for (let i = hub.size; i < LIVE_CAPS.perOrg; i++) hub.open(spec({ memberId: 5_000 + i, address: `m${i}` }), new FakeSink());
        expect(hub.size).toBe(LIVE_CAPS.perOrg);

        const dispatcher = new FakeSink();
        expect(hub.open(spec({ memberId: 77, address: 'desk', staff: true }), dispatcher).ok).toBe(true);
        expect(clients[0].controls().at(-1)).toEqual({ control: 'end', data: { reason: 'replaced' } });
        expect(hub.size).toBe(LIVE_CAPS.perOrg);
        // A Client at the org cap is refused (its own share is not full now, the org is).
        expect(hub.open(spec({ memberId: 9_999, address: 'y', client: true }), new FakeSink())).toEqual({ ok: false, status: 503, reason: 'org' });
        hub.resetForTests();
    });

    it('an org full of members refuses a member and ends no Client of another org', () => {
        const hub = new LiveHub();
        const elsewhere = new FakeSink();
        hub.open(spec({ orgId: ORG_B, memberId: 1, address: 'e', client: true }), elsewhere);
        for (let i = 0; i < LIVE_CAPS.perOrg; i++) hub.open(spec({ memberId: 1_000 + i, address: `a${i}` }), new FakeSink());
        expect(hub.open(spec({ memberId: 2, address: 'fresh' }), new FakeSink())).toEqual({ ok: false, status: 503, reason: 'org' });
        expect(elsewhere.ended).toBe(false);
        hub.resetForTests();
    });

    it('a refused open ends nobody: the Client the across-org address cap would end stays when the org cap then refuses', () => {
        let now = 0;
        const hub = new LiveHub({ now: () => ++now });
        // One address across orgs at its cap, its oldest stream another org's Client.
        const client = new FakeSink();
        hub.open(spec({ orgId: orgN(0), memberId: 1, address: 'cgnat', client: true }), client);
        for (let i = 1; i < LIVE_ADDRESS_ACROSS_ORGS; i++) hub.open(spec({ orgId: orgN(1 + Math.floor(i / 20)), memberId: 1 + i, address: 'cgnat' }), new FakeSink());
        // ORG_A full of members on other addresses: no Client of its own to end.
        for (let i = 0; i < LIVE_CAPS.perOrg; i++) hub.open(spec({ memberId: 1_000 + i, address: `a${i}` }), new FakeSink());
        const size = hub.size;
        expect(hub.open(spec({ memberId: 9_000, address: 'cgnat' }), new FakeSink())).toEqual({ ok: false, status: 503, reason: 'org' });
        expect(client.ended).toBe(false);
        expect(hub.size).toBe(size);
        hub.resetForTests();
    });

    it('at the address cap within an org a member ends the oldest Client on that address', () => {
        let now = 0;
        const hub = new LiveHub({ now: () => ++now });
        const sinks: FakeSink[] = [];
        for (let i = 0; i < LIVE_CAPS.perAddress; i++) {
            const s = new FakeSink();
            sinks.push(s);
            hub.open(spec({ memberId: 1_000 + i, client: i >= 20 }), s);
        }
        expect(hub.open(spec({ memberId: 9_000, client: true }), new FakeSink())).toEqual({ ok: false, status: 503, reason: 'address' });
        expect(hub.open(spec({ memberId: 9_001 }), new FakeSink()).ok).toBe(true);
        expect(sinks[20].ended).toBe(true);
        expect(sinks.filter(s => s.ended)).toHaveLength(1);
        hub.resetForTests();
    });

    it('the across-org address cap makes way the same: a member ends the oldest Client that address holds', () => {
        let now = 0;
        const hub = new LiveHub({ now: () => ++now });
        const first = new FakeSink();
        hub.open(spec({ orgId: orgN(0), memberId: 1, address: 'cgnat', client: true }), first);
        for (let i = 1; i < LIVE_ADDRESS_ACROSS_ORGS; i++) hub.open(spec({ orgId: orgN(Math.floor(i / 20)), memberId: 1 + i, address: 'cgnat' }), new FakeSink());
        expect(hub.open(spec({ orgId: orgN(99), memberId: 900, address: 'cgnat' }), new FakeSink()).ok).toBe(true);
        expect(first.ended).toBe(true);
        expect(hub.open(spec({ orgId: orgN(99), memberId: 901, address: 'cgnat' }), new FakeSink())).toEqual({ ok: false, status: 503, reason: 'address' });
        hub.resetForTests();
    });
});

describe('one Discord identity across orgs', () => {
    it('holds at most perIdentity streams in the whole process: its own oldest makes way', () => {
        let now = 0;
        const hub = new LiveHub({ now: () => ++now });
        const sinks: FakeSink[] = [];
        for (let o = 0; o < 30; o++) {
            for (let t = 0; t < 12; t++) {
                const s = new FakeSink();
                sinks.push(s);
                expect(hub.open(spec({ orgId: orgN(o), memberId: 100 + o, sessionIssuedAtMs: t, address: `a${o}`, identity: discordIdOf(1) }), s).ok).toBe(true);
            }
        }
        expect(hub.size).toBe(LIVE_CAPS.perIdentity);
        expect(sinks.slice(-LIVE_CAPS.perIdentity).every(s => !s.ended)).toBe(true);
        expect(sinks[0].controls().at(-1)).toEqual({ control: 'end', data: { reason: 'replaced' } });
        // Another person is untouched.
        expect(hub.open(spec({ orgId: orgN(0), memberId: 1, address: 'z', identity: discordIdOf(2) }), new FakeSink()).ok).toBe(true);
        hub.resetForTests();
    });

    it('a member of a few orgs with a few tabs each fits', () => {
        const hub = new LiveHub();
        for (const org of [ORG_A, ORG_B, orgN(3)]) {
            for (let t = 0; t < 4; t++) expect(hub.open(spec({ orgId: org, memberId: org.charCodeAt(0), sessionIssuedAtMs: t, identity: discordIdOf(5) }), new FakeSink()).ok).toBe(true);
        }
        expect(hub.size).toBe(12);
        hub.resetForTests();
    });
});

describe('the door marks the stream', () => {
    it('its Discord identity, and a Client by the Client role\'s id (an unplaced Client role counts as one)', async () => {
        const { openLiveStream } = await import('../api/live');
        const specs: Array<Record<string, unknown>> = [];
        const hub = {
            cutSince: () => false,
            open: (s: Record<string, unknown>) => { specs.push(s); return { ok: true, stream: {} }; },
        } as unknown as LiveHub;
        const req = { socket: null } as never;
        const res = { on: () => undefined } as never;
        const pass = (roleId: number, clientRoleId: number | null) => ({
            ctx: { type: 'TENANT', organizationId: ORG_A }, token: 't', actorIp: '198.51.100.7', passesWindow: false, judgementSeq: 1, gone: () => false,
            admission: { ok: true, user: { id: 5, roleId, discordId: discordIdOf(7) }, sessionIssuedAtMs: 1, expiresAtMs: Date.now() + 1e6, clientRoleId, staff: false },
        }) as never;
        openLiveStream(req, res, hub, pass(9, 9));
        openLiveStream(req, res, hub, pass(3, 9));
        openLiveStream(req, res, hub, pass(3, null));
        expect(specs.map(s => s.client)).toEqual([true, false, true]);
        expect(specs.every(s => s.identity === discordIdOf(7))).toBe(true);
    });
});

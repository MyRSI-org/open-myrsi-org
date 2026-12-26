// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { FakeVoiceDb } from './fixtures/commsVoiceDb';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// voice-x7: the operator's platform:force_logout_all and the maintenance close end every voice join on the platform, not only the
// lease holders'. The REAL door (commsCutSignal.ts endEverySessionVoice) over the REAL walk (commsCut.ts endEveryVoice), the real
// reads on the voice world's database and LiveKit as fakeLiveKitRooms (a project is its API key): every org with a LiveKit has
// everyone MyRSI can name taken out of its rooms with no verdict (a join no lease row names included, a guest on a joint net by the
// host's walk), every org holding a lease row has its rows ended, each org as its id is read, a failed read asked once more, a hung
// LiveKit held to its org's time, the bound said, and a join after the sign-out (a member who signed in again) left on. The
// portal's two acts send the signal (tests/maintenanceWindowActions and tests/portalSessionDispatch, which pins the watermark it
// carries).
// =============================================================================

const h = vi.hoisted(() => ({
    db: null as unknown as FakeVoiceDb,
    audits: [] as Array<Record<string, unknown>>,
    logs: [] as Array<{ level: string; msg: string; fields?: Record<string, unknown> }>,
    leasePage: null as null | ((after: string | null) => Promise<string[]>),
    holdersFail: new Map<string, number>(),
    onHolders: null as null | ((org: string) => void),
}));

vi.unmock('../lib/db/commsCutSignal.js');
vi.mock('../lib/supabaseServer.js', async () => {
    const { makeVoiceDb } = await import('./fixtures/commsVoiceDb');
    h.db = makeVoiceDb();
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/livekitRooms.js', async () => (await import('./fixtures/fakeLiveKitRooms')).fakeRooms);
vi.mock('../lib/audit', () => ({ securityAudit: (r: Record<string, unknown>) => { h.audits.push(r); }, auditLog: vi.fn() }));
vi.mock('../lib/secrets.js', async () => (await import('./helpers/secretsMock')).withOrgSecrets({ getOrgSecret: async () => null }));
vi.mock('../lib/pushTransport.js', () => ({ deliverPush: async () => undefined, loadRecipientProfiles: async () => new Map() }));
vi.mock('../lib/log.js', async (importOriginal) => {
    const real = await importOriginal<Record<string, unknown>>();
    const at = (level: string) => (msg: string, fields?: Record<string, unknown>) => { h.logs.push({ level, msg, fields }); };
    const logger: Record<string, unknown> = { debug: at('debug'), info: at('info'), warn: at('warn'), error: at('error') };
    logger.child = () => logger;
    return { ...real, log: logger };
});
// The lease half's page reader, passed through unless a test answers a page itself; an org's holders read fails while a test says.
vi.mock('../lib/db/commsVoice.js', async (importOriginal) => {
    const real = await importOriginal<typeof import('../lib/db/commsVoice')>();
    return {
        ...real,
        leaseOrgsAfter: (after: string | null) => (h.leasePage ? h.leasePage(after) : real.leaseOrgsAfter(after)),
        leaseHoldersIn: async (org: string, room?: string) => {
            h.onHolders?.(org);
            const left = h.holdersFail.get(org) ?? 0;
            if (left > 0) {
                h.holdersFail.set(org, left - 1);
                throw new Error('the holders could not be read');
            }
            return real.leaseHoldersIn(org, room);
        },
    };
});

const { endEverySessionVoice, signalEverySessionEnded } = await import('../lib/db/commsCutSignal');
const { endEveryVoice, checkOrgNets, netCheckPlaces } = await import('../lib/commsCut');
const { MAX_STATUS_ROOMS, leaseVoice } = await import('../lib/radio');
const { voiceLeaseLimiter } = await import('../lib/authRateLimit');
const { leaseHoldersIn, LEASE_HOLDERS_MAX } = await import('../lib/db/commsVoice');
const { opNetIdentityOf } = await import('../lib/db/opGuests');
const { cache } = await import('../lib/cache');
const { lk } = await import('./fixtures/fakeLiveKitRooms');
const W = await import('./fixtures/commsVoiceWorld');
const { ORG, OTHER, OP_LIVE, M, seedWorld, seedLease } = W;

const DISPATCH_ROOM = 'radio-dispatch';
const OP_ROOM = `op-radio-${OP_LIVE}`;
const leaseRows = (): string[] => (h.db.tables.comms_voice_leases ?? []).map((r) => `${String(r.organization_id).slice(0, 4)}:${String(r.user_id)}`);
const warned = (part: string) => h.logs.filter((l) => l.level === 'warn' && l.msg.includes(part));
const timeout = { code: '57014', message: 'canceling statement due to statement timeout' } as never;

beforeEach(() => {
    seedWorld(h.db);
    cache.clear();
    lk.reset();
    netCheckPlaces.reset();
    h.audits = [];
    h.logs = [];
    h.leasePage = null;
    h.holdersFail = new Map();
    h.onHolders = null;
});

describe('force sign-out and Close end every voice join on the platform', () => {
    it('a join no lease row names is out, beside a leased member, and another org\'s identity on the project is left alone', async () => {
        seedLease(h.db, M.onDuty, ORG, { talk: DISPATCH_ROOM });
        // radio:auth mints with no lease row: the dispatcher is on the net and no row names him.
        lk.seat('org-key', DISPATCH_ROOM, String(M.dispatcher), String(M.onDuty), String(M.otherMember));
        const out = await endEverySessionVoice();
        expect(lk.in('org-key', DISPATCH_ROOM)).toEqual([String(M.otherMember)]);
        expect(out.carrierOrgs).toEqual([ORG, OTHER]);
        expect(out.leaseOrgs).toEqual([ORG]);
        expect(out.complete).toBe(true);
        expect(leaseRows()).toEqual([]);
        const removed = h.audits.filter((a) => a.event === 'comms.cut.removed');
        expect(removed.map((a) => a.targetUserId).sort()).toEqual([M.dispatcher, M.onDuty].sort());
        expect(removed.every((a) => a.reason === 'session_ended')).toBe(true);
    });

    it('an org holding no lease row at all is walked: its seated member is out', async () => {
        lk.seat('org-key', DISPATCH_ROOM, String(M.dispatcher));
        lk.seat('their-key', DISPATCH_ROOM, String(M.otherDispatcher));
        const out = await endEverySessionVoice();
        expect(lk.in('org-key', DISPATCH_ROOM)).toEqual([]);
        expect(lk.in('their-key', DISPATCH_ROOM)).toEqual([]);
        expect(out.leaseOrgs).toEqual([]);
        expect(out.removed).toBe(2);
    });

    it('a guest on a joint net is out by the host\'s walk, with no lease row anywhere', async () => {
        h.db.tables.operation_allied_orgs = [{ id: 1, operation_id: OP_LIVE, organization_id: OTHER, accepted: true }];
        const guest = opNetIdentityOf(OP_LIVE, M.otherMember);
        lk.seat('org-key', OP_ROOM, guest, String(M.dispatcher));
        await endEverySessionVoice();
        expect(lk.in('org-key', OP_ROOM)).toEqual([]);
        expect(h.audits.find((a) => a.targetUserId === M.otherMember)).toMatchObject({ organizationId: OTHER, room: OP_ROOM });
    });

    it('lapsed lease rows end too, and an org whose LiveKit holds nobody still has its rows ended', async () => {
        seedLease(h.db, M.onDuty, ORG, { talk: DISPATCH_ROOM }, -60_000);
        seedLease(h.db, M.otherMember, OTHER, { monitors: [DISPATCH_ROOM] });
        const out = await endEverySessionVoice();
        expect(leaseRows()).toEqual([]);
        expect(out.leaseOrgs).toEqual([ORG, OTHER]);
    });
});

describe('a failed read never ends the walk where it stands', () => {
    it('a page of orgs that fails once is asked again, and every join still ends', async () => {
        lk.seat('org-key', DISPATCH_ROOM, String(M.dispatcher));
        h.db.failNext.push({ table: 'settings', verb: 'select', error: timeout });
        const out = await endEverySessionVoice();
        expect(lk.in('org-key', DISPATCH_ROOM)).toEqual([]);
        expect(out.complete).toBe(true);
    });

    it('each org ends as its id is read: a later page that fails twice stops the walk, says how far it got, and claims nothing', async () => {
        seedLease(h.db, M.onDuty, ORG, { talk: DISPATCH_ROOM });
        seedLease(h.db, M.otherMember, OTHER, { talk: DISPATCH_ROOM });
        let reads = 0;
        h.leasePage = async (after) => {
            reads++;
            if (after === null) return [ORG];
            throw new Error('canceling statement due to statement timeout');
        };
        const out = await endEverySessionVoice();
        expect(reads).toBe(3);
        expect(out.leaseOrgs).toEqual([ORG]);
        expect(leaseRows()).toEqual([`${OTHER.slice(0, 4)}:${M.otherMember}`]);
        expect(out.complete).toBe(false);
        expect(warned('stopped at a page of orgs it could not read')[0]?.fields).toMatchObject({ half: 'leases', reached: 1, after: ORG });
        expect(warned('did not reach every voice join')).toHaveLength(1);
        expect(h.logs.some((l) => l.msg.includes('walked every org'))).toBe(false);
        expect(JSON.stringify(h.logs)).not.toContain('canceling statement');
    });

    it('an org whose holders cannot be read twice is passed, and the orgs after it still end', async () => {
        seedLease(h.db, M.onDuty, ORG, { talk: DISPATCH_ROOM });
        seedLease(h.db, M.otherMember, OTHER, { talk: DISPATCH_ROOM });
        h.holdersFail.set(ORG, 2);
        const out = await endEverySessionVoice();
        expect(out.leaseOrgs).toEqual([ORG, OTHER]);
        expect(leaseRows()).toEqual([`${ORG.slice(0, 4)}:${M.onDuty}`]);
        expect(out.complete).toBe(false);
        expect(warned('voice seats could not be read for the platform sign-out')[0]?.fields).toMatchObject({ organizationId: ORG });
    });

    it('an org whose holders read fails once is asked again, and its rows end', async () => {
        seedLease(h.db, M.onDuty, ORG, { talk: DISPATCH_ROOM });
        h.holdersFail.set(ORG, 1);
        const out = await endEverySessionVoice();
        expect(leaseRows()).toEqual([]);
        expect(out.complete).toBe(true);
    });
});

describe('the walk\'s bounds', () => {
    it('an org whose LiveKit hangs holds its slot for its own time only; the other org still ends and nothing is claimed', async () => {
        let release: () => void = () => undefined;
        lk.removeGateFor.set('org-key', new Promise<void>((resolve) => { release = resolve; }));
        lk.seat('org-key', DISPATCH_ROOM, String(M.dispatcher));
        lk.seat('their-key', DISPATCH_ROOM, String(M.otherDispatcher));
        try {
            const out = await endEveryVoice(Date.now(), { orgBudgetMs: 300 });
            expect(lk.in('their-key', DISPATCH_ROOM)).toEqual([]);
            expect(out.complete).toBe(false);
            expect(warned('still ending at the end of its time')[0]?.fields).toMatchObject({ half: 'carriers', organizationId: ORG });
        } finally {
            release();
        }
    }, timeBudget(10_000));

    it('a walk stopped at its bound says so', async () => {
        lk.seat('org-key', DISPATCH_ROOM, String(M.dispatcher));
        lk.seat('their-key', DISPATCH_ROOM, String(M.otherDispatcher));
        const out = await endEveryVoice(Date.now(), { maxOrgs: 1 });
        expect(out.carrierOrgs).toEqual([ORG]);
        expect(lk.in('their-key', DISPATCH_ROOM)).toEqual([String(M.otherDispatcher)]);
        expect(out.complete).toBe(false);
        expect(warned('stopped at its bound')[0]?.fields).toMatchObject({ half: 'carriers', reached: 1, bound: 1 });
    });

    it('a holders read stopped at its bound says so', async () => {
        h.db.tables.comms_voice_leases = Array.from({ length: 2_000 }, (_, i) => (
            { user_id: 1_000 + i, organization_id: ORG, room: DISPATCH_ROOM, listen: 'monitor', expires_at: W.isoIn(60_000) }));
        expect(await leaseHoldersIn(ORG)).toHaveLength(2_000);
        expect(warned('voice lease holders read stopped at its bound')[0]?.fields).toMatchObject({ organizationId: ORG, holders: 2_000 });
    });

    it('a walk whose holders read stopped at its bound claims nothing: not complete, and no line saying every org was walked', async () => {
        const endedAt = Date.now();
        // 2,001 holders, each row last renewed before the watermark: none signed in again.
        h.db.tables.comms_voice_leases = Array.from({ length: LEASE_HOLDERS_MAX + 1 }, (_, i) => (
            { user_id: 1_000 + i, organization_id: ORG, room: DISPATCH_ROOM, listen: 'monitor', expires_at: W.isoIn(10_000) }));
        const out = await endEveryVoice(endedAt, { orgBudgetMs: 600_000 });
        // The holder past the bound was never read, so his row is left.
        expect((h.db.tables.comms_voice_leases ?? []).map((r) => r.user_id)).toEqual([1_000 + LEASE_HOLDERS_MAX]);
        expect(out.complete).toBe(false);
        expect(h.logs.some((l) => l.msg.includes('walked every org'))).toBe(false);
        expect(warned('did not reach every voice join')).toHaveLength(1);
        expect(warned('voice lease holders read stopped at its bound')).toHaveLength(1);
    }, timeBudget(120_000));

    it('the leases\' half starts no removal past its org\'s time: at most four an org, none after the walk returns', async () => {
        const endedAt = Date.now();
        const orgs = Array.from({ length: 8 }, (_, i) => `cccccccc-0000-4000-8000-00000000000${i}`);
        h.db.tables.organizations = [...(h.db.tables.organizations ?? []), ...orgs.map((id) => W.org(id))];
        h.db.tables.settings = [
            ...(h.db.tables.settings ?? []),
            ...orgs.map((id, i) => ({ organization_id: id, key: 'radioConfig', value: { channelName: 'dispatch', url: `wss://lk${i}.example`, apiKey: `k${i}`, apiSecret: `s${i}` } })),
        ];
        // A holder in each org from before the watermark, and twelve more in the first.
        h.db.tables.comms_voice_leases = [
            ...orgs.map((id, i) => ({ user_id: 5_000 + i, organization_id: id, room: DISPATCH_ROOM, listen: 'monitor', expires_at: W.isoIn(10_000) })),
            ...Array.from({ length: 12 }, (_, i) => ({ user_id: 6_000 + i, organization_id: orgs[0], room: DISPATCH_ROOM, listen: 'monitor', expires_at: W.isoIn(10_000) })),
        ];
        // Every LiveKit's room list fails (so each org's holders go by their rows' rooms, blind), and every removal hangs until released.
        lk.onListRooms = () => { throw new Error('LiveKit ListRooms request failed.'); };
        let release: () => void = () => undefined;
        lk.removeGate = new Promise<void>((resolve) => { release = resolve; });
        try {
            const out = await endEveryVoice(endedAt, { orgBudgetMs: 300 });
            expect(out.complete).toBe(false);
            const atReturn = lk.tried.length;
            const perKey = (key: string): number => lk.tried.filter((t) => t.key === key).length;
            // The first org's thirteen holders: the four it had started before its time, and no more.
            expect(perKey('k0')).toBe(4);
            for (let i = 1; i < orgs.length; i++) expect(perKey(`k${i}`)).toBe(1);
            expect(lk.peakInFlight).toBe(atReturn);
            release();
            await vi.waitFor(() => expect(lk.inFlight).toBe(0));
            await new Promise((resolve) => { setTimeout(resolve, 50); });
            // Nothing was started after the walk returned, past every org's time.
            expect(lk.tried.length).toBe(atReturn);
            expect(perKey('k0')).toBe(4);
        } finally {
            release();
        }
    }, timeBudget(30_000));
});

describe('a member who signed in again after the watermark keeps the seat they took since', () => {
    it('a join LiveKit times after the sign-out stays, rows and all; one before it, or untimed, is out', async () => {
        const endedAt = Date.now() - 60_000;
        seedLease(h.db, M.dispatcher, ORG, { talk: DISPATCH_ROOM });
        lk.seat('org-key', DISPATCH_ROOM,
            { identity: String(M.dispatcher), joinedAtMs: endedAt + 5_000 },
            { identity: String(M.onDuty), joinedAtMs: endedAt - 5_000 },
            String(M.lead));
        const out = await endEverySessionVoice(endedAt);
        expect(lk.in('org-key', DISPATCH_ROOM)).toEqual([String(M.dispatcher)]);
        expect(leaseRows()).toEqual([`${ORG.slice(0, 4)}:${M.dispatcher}`]);
        expect(out.spared).toBe(1);
        expect(out.removed).toBe(2);
    });

    it('the signal carries the watermark it is handed to the walk behind the act', async () => {
        const endedAt = Date.now() - 60_000;
        lk.seat('org-key', DISPATCH_ROOM,
            { identity: String(M.dispatcher), joinedAtMs: endedAt + 5_000 },
            { identity: String(M.onDuty), joinedAtMs: endedAt - 5_000 });
        signalEverySessionEnded(new Date(endedAt).toISOString());
        await vi.waitFor(() => expect(h.logs.some((l) => l.msg.includes('the platform sign-out walked every org'))).toBe(true));
        expect(lk.in('org-key', DISPATCH_ROOM)).toEqual([String(M.dispatcher)]);
    });
});

describe('the leases\' half keeps the watermark too (voice-x7 review MEDIUM 1)', () => {
    // The leases' half reaches an org only after every carrier org has finished: long enough for a member to sign in again and
    // rejoin after the carriers' half passed his org. They sit down as that half reads the org's holders, before their rows are
    // read. Someone from before the sign-out sits on the room, so the carriers' half lists it.
    const rejoinAtLeasesHalf = (endedAt: number, ...people: Array<string | { identity: string; joinedAtMs: number }>) => {
        lk.seat('org-key', DISPATCH_ROOM, { identity: String(M.onDuty), joinedAtMs: endedAt - 10_000 });
        h.onHolders = (org) => {
            if (org === ORG) lk.seat('org-key', DISPATCH_ROOM, ...people);
        };
    };

    it('a holder whose row was written after the watermark keeps his rows and a join LiveKit gives no time for', async () => {
        const endedAt = Date.now() - 60_000;
        // His new session's row (written since: it expires later than endedAt plus a lease's life); his join untimed.
        seedLease(h.db, M.dispatcher, ORG, { talk: DISPATCH_ROOM });
        rejoinAtLeasesHalf(endedAt, String(M.dispatcher));
        const out = await endEveryVoice(endedAt);
        expect(lk.removed.filter((r) => r.identity === String(M.dispatcher))).toEqual([]);
        expect(leaseRows()).toEqual([`${ORG.slice(0, 4)}:${M.dispatcher}`]);
        expect(out.spared).toBe(1);
        expect(out.complete).toBe(true);
        expect(h.audits.some((a) => a.event === 'comms.cut.removed' && a.targetUserId === M.dispatcher)).toBe(false);
        expect(lk.removed.filter((r) => r.identity === String(M.onDuty))).toHaveLength(1);
    });

    it('a holder of rows from before it who rejoined after the carriers\' half passed: his old rows end, his new join stays', async () => {
        const endedAt = Date.now() - 60_000;
        // A row last renewed before the watermark (it expires within a lease's life of it).
        seedLease(h.db, M.dispatcher, ORG, { talk: DISPATCH_ROOM }, 10_000);
        rejoinAtLeasesHalf(endedAt, { identity: String(M.dispatcher), joinedAtMs: endedAt + 30_000 });
        const out = await endEveryVoice(endedAt);
        expect(lk.in('org-key', DISPATCH_ROOM)).toEqual([String(M.dispatcher)]);
        expect(leaseRows()).toEqual([]);
        expect(out.spared).toBe(1);
        expect(h.audits.some((a) => a.event === 'comms.cut.removed' && a.targetUserId === M.dispatcher)).toBe(false);
    });

    it('a guest with a row from before it who rejoined a joint net after the carriers\' half passed: the new join stays', async () => {
        const endedAt = Date.now() - 60_000;
        h.db.tables.operation_allied_orgs = [{ id: 1, operation_id: OP_LIVE, organization_id: OTHER, accepted: true }];
        const guest = opNetIdentityOf(OP_LIVE, M.otherMember);
        seedLease(h.db, M.otherMember, OTHER, { monitors: [OP_ROOM] }, 10_000);
        h.onHolders = (org) => {
            if (org === OTHER) lk.seat('org-key', OP_ROOM, { identity: guest, joinedAtMs: endedAt + 30_000 });
        };
        const out = await endEveryVoice(endedAt);
        expect(lk.in('org-key', OP_ROOM)).toEqual([guest]);
        expect(leaseRows()).toEqual([]);
        expect(out.spared).toBe(1);
    });

    it('a holder of rows from before it whose join is from before it, or untimed, is out', async () => {
        const endedAt = Date.now() - 60_000;
        seedLease(h.db, M.dispatcher, ORG, { talk: DISPATCH_ROOM }, 10_000);
        seedLease(h.db, M.lead, ORG, { talk: DISPATCH_ROOM }, 10_000);
        rejoinAtLeasesHalf(endedAt, { identity: String(M.dispatcher), joinedAtMs: endedAt - 1_000 }, String(M.lead));
        const out = await endEveryVoice(endedAt);
        expect(lk.in('org-key', DISPATCH_ROOM)).toEqual([]);
        expect(leaseRows()).toEqual([]);
        expect(out.spared).toBe(0);
        const removed = h.audits.filter((a) => a.event === 'comms.cut.removed').map((a) => a.targetUserId);
        expect(removed).toEqual(expect.arrayContaining([M.dispatcher, M.lead, M.onDuty]));
    });
});

describe('an org whose own list does not reach still has its holders taken out, by their rows\' rooms', () => {
    // An unleased occupant is judged, and the floor holds a signed-out member.
    it('over MAX_STATUS_ROOMS: a holder from before the sign-out is out by his row\'s room; one who signed in since keeps his net', async () => {
        const endedAt = Date.now() - 60_000;
        seedLease(h.db, M.onDuty, ORG, { talk: DISPATCH_ROOM }, 10_000);
        seedLease(h.db, M.dispatcher, ORG, { talk: 'radio-ops' });
        lk.seat('org-key', DISPATCH_ROOM, { identity: String(M.onDuty), joinedAtMs: endedAt - 5_000 });
        lk.seat('org-key', 'radio-ops', { identity: String(M.dispatcher), joinedAtMs: endedAt + 5_000 });
        for (let i = 0; i < MAX_STATUS_ROOMS; i++) lk.seat('org-key', `radio-filler-${i}`);
        const out = await endEveryVoice(endedAt);
        expect(lk.in('org-key', DISPATCH_ROOM)).toEqual([]);
        expect(lk.in('org-key', 'radio-ops')).toEqual([String(M.dispatcher)]);
        expect(leaseRows()).toEqual([`${ORG.slice(0, 4)}:${M.dispatcher}`]);
        expect(h.audits.filter((a) => a.event === 'comms.cut.removed')).toEqual([
            expect.objectContaining({ targetUserId: M.onDuty, room: DISPATCH_ROOM, reason: 'session_ended' }),
        ]);
        // The carriers' half could not list the org, and says so.
        expect(out.complete).toBe(false);
        expect(warned('LiveKit rooms could not be read for the platform sign-out')[0]?.fields).toMatchObject({ organizationId: ORG, reason: 'over_limit' });
    });

    it('a room list that fails: the same, the join time unknown, so out', async () => {
        const endedAt = Date.now() - 60_000;
        seedLease(h.db, M.onDuty, ORG, { talk: DISPATCH_ROOM, monitors: ['radio-unit-10'] }, 10_000);
        lk.seat('org-key', DISPATCH_ROOM, String(M.onDuty));
        lk.seat('org-key', 'radio-unit-10', String(M.onDuty));
        lk.onListRooms = (key) => {
            if (key === 'org-key') throw new Error('LiveKit ListRooms request failed.');
        };
        await endEveryVoice(endedAt);
        expect(lk.in('org-key', DISPATCH_ROOM)).toEqual([]);
        expect(lk.in('org-key', 'radio-unit-10')).toEqual([]);
        expect(leaseRows()).toEqual([]);
    });

    it('one room whose list fails in both halves: the holder is out of it by his row\'s room, and only of that room blind', async () => {
        const endedAt = Date.now() - 60_000;
        seedLease(h.db, M.onDuty, ORG, { talk: DISPATCH_ROOM, monitors: ['radio-unit-10'] }, 10_000);
        lk.seat('org-key', DISPATCH_ROOM, { identity: String(M.onDuty), joinedAtMs: endedAt - 5_000 });
        lk.seat('org-key', 'radio-unit-10', { identity: String(M.dispatcher), joinedAtMs: endedAt + 5_000 });
        // The carriers' half reads it twice, the leases' half once.
        lk.failLists.set(`org-key|${DISPATCH_ROOM}`, 3);
        await endEveryVoice(endedAt);
        expect(lk.in('org-key', DISPATCH_ROOM)).toEqual([]);
        expect(lk.in('org-key', 'radio-unit-10')).toEqual([String(M.dispatcher)]);
        expect(lk.tried.filter((t) => t.identity === String(M.onDuty)).map((t) => t.room)).toEqual([DISPATCH_ROOM]);
    });
});

describe('the platform sign-out spares a join, never a member', () => {
    // His old session's join sits on radio-ops, which the carriers' half cannot list (both its reads fail). He still goes to the
    // leases' half.
    const signedInAgain = (endedAt: number): void => {
        seedLease(h.db, M.onDuty, ORG, { talk: 'radio-ops', monitors: ['radio-unit-10'] }, 10_000);
        lk.seat('org-key', 'radio-ops', { identity: String(M.onDuty), joinedAtMs: endedAt - 30_000 });
        lk.seat('org-key', 'radio-unit-10', { identity: String(M.onDuty), joinedAtMs: endedAt + 20_000 });
        lk.failLists.set('org-key|radio-ops', 2);
    };

    it('the leases\' half lists the old join and ends it; the new join stays', async () => {
        const endedAt = Date.now() - 60_000;
        signedInAgain(endedAt);
        const out = await endEveryVoice(endedAt);
        expect(lk.in('org-key', 'radio-ops')).toEqual([]);
        expect(lk.in('org-key', 'radio-unit-10')).toEqual([String(M.onDuty)]);
        expect(lk.removed).toEqual([{ key: 'org-key', room: 'radio-ops', identity: String(M.onDuty) }]);
        expect(leaseRows()).toEqual([]);
        expect(out.spared).toBe(1);
    });

    it('where the leases\' half cannot list the org either, the old room goes by his row and the join the carriers\' half spared stays', async () => {
        const endedAt = Date.now() - 60_000;
        signedInAgain(endedAt);
        // The carriers' half's room list answers; every one after it fails.
        let lists = 0;
        lk.onListRooms = (key) => {
            if (key === 'org-key' && ++lists > 1) throw new Error('LiveKit ListRooms request failed.');
        };
        const out = await endEveryVoice(endedAt);
        expect(lk.in('org-key', 'radio-ops')).toEqual([]);
        expect(lk.in('org-key', 'radio-unit-10')).toEqual([String(M.onDuty)]);
        expect(lk.tried.filter((t) => t.room === 'radio-unit-10')).toEqual([]);
        expect(lk.removed).toEqual([{ key: 'org-key', room: 'radio-ops', identity: String(M.onDuty) }]);
        expect(out.spared).toBe(1);
    });

    it('his new dock has leased since (a fresh row): his rows stay, the old join still ends, the new one stays, and the minute pass keeps it so', async () => {
        const endedAt = Date.now() - 60_000;
        signedInAgain(endedAt);
        voiceLeaseLimiter._reset();
        await leaseVoice(ORG, M.onDuty, { talk: 'radio-unit-10', monitors: [] });
        expect((h.db.tables.comms_voice_leases ?? []).map((r) => r.room)).toEqual(['radio-unit-10']);
        const out = await endEveryVoice(endedAt);
        expect(lk.in('org-key', 'radio-ops')).toEqual([]);
        expect(lk.in('org-key', 'radio-unit-10')).toEqual([String(M.onDuty)]);
        expect(lk.removed).toEqual([{ key: 'org-key', room: 'radio-ops', identity: String(M.onDuty) }]);
        // The leases' half listed radio-ops for him (the carriers' half's two reads failed).
        expect(lk.listed.filter((l) => l.room === 'radio-ops')).toHaveLength(3);
        expect(leaseRows()).toEqual([`${ORG.slice(0, 4)}:${M.onDuty}`]);
        expect(out.spared).toBe(1);
        for (const after of [0, 125_000, 10 * 60_000]) await checkOrgNets(ORG, 'minute_pass', { judge: 'unleased' }, Date.now() + after);
        expect(lk.in('org-key', 'radio-unit-10')).toEqual([String(M.onDuty)]);
        expect(lk.removed).toHaveLength(1);
    });
});

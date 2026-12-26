// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { FakeVoiceDb, Row, Verb } from './fixtures/commsVoiceDb';

// =============================================================================
// The room and org checks and the minute pass (lib/commsCut.ts checkRoom, checkOrgNets, runNetChecks, the third half of
// comms_lapse), from LiveKit's own list, over the constraint-true fake with the real floor. A LiveKit project is its API key
// here, so two orgs handed one key SHARE a project: `radio-dispatch` is both orgs' room. What this pins.
//   - an occupant with no live lease who no longer holds the net goes; one with a live lease is skipped (their renewal
//     judged them); a tampered client that never leased goes; one who still holds the net stays;
//   - another org's occupant on a shared project is NEVER touched, and a room whose row is not this org's is skipped;
//   - an identity it cannot name is left alone and counted: never remove what MyRSI did not mint; a guest is judged in THEIR org;
//   - What is ours still says `failed`; the removal lands on the next pass.
//   - no work is started past the budget: `deferred`, and the next minute starts elsewhere;
//   - a database blip cuts nobody here either, and an unplaced Client role cuts nobody at all;
//   - a deleted net's room is checked without a DeleteRoom.
// =============================================================================

const h = vi.hoisted(() => ({
    db: null as unknown as FakeVoiceDb,
    audits: [] as Array<Record<string, unknown>>,
}));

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

const { checkOrgNets, checkRoom, judgeJoin, runNetChecks, netCheckPlaces, NET_CHECK_BUDGET_MS } = await import('../lib/commsCut');
const { liveKitRoomName } = await import('../lib/livekitRoomName');
const { runCommsLapse } = await import('../lib/db/sweeps/comms');
const { MAX_STATUS_ROOMS } = await import('../lib/radio');
const { opNetIdentityOf } = await import('../lib/db/opGuests');
const { cache } = await import('../lib/cache');
const { lk } = await import('./fixtures/fakeLiveKitRooms');
const W = await import('./fixtures/commsVoiceWorld');
const { ORG, OTHER, OP_LIVE, M, seedWorld, seedLease } = W;

const OP_ROOM = `op-radio-${OP_LIVE}`;
const userRow = (id: number): Row => h.db.tables.users.find(u => u.id === id)!;
const removedFrom = (room: string) => lk.removed.filter(r => r.room === room).map(r => r.identity).sort();

/** Hand the other org this org's LiveKit: one project, two orgs. */
function shareProject(): void {
    const value = h.db.tables.settings.find(s => s.organization_id === ORG && s.key === 'radioConfig')!.value;
    h.db.tables.settings.find(s => s.organization_id === OTHER && s.key === 'radioConfig')!.value = value;
}

beforeEach(() => {
    seedWorld(h.db);
    cache.clear();
    lk.reset();
    netCheckPlaces.reset();
    h.audits = [];
});
afterEach(() => {
    vi.restoreAllMocks();
});

// A join the org's own LiveKit reports (api/livekitWebhook.ts) is judged at once, as the minute pass judges an unleased occupant; a
// client walking back in on a kept token is out within a second, never a minute.
describe('judgeJoin: a join is judged the moment LiveKit reports it', () => {
    it('a member who no longer holds the net, walking back in on a kept token: out at once, audited as a join', async () => {
        lk.seat('org-key', 'radio-unit-20', String(M.onDuty));
        const out = await judgeJoin(ORG, liveKitRoomName(ORG, 'radio-unit-20'), String(M.onDuty), Date.now());
        expect(out.removed).toBe(1);
        expect(removedFrom('radio-unit-20')).toEqual([String(M.onDuty)]);
        expect(h.audits).toEqual([{ event: 'comms.cut.removed', outcome: 'removed', organizationId: ORG, actorUserId: M.onDuty, targetUserId: M.onDuty, room: 'radio-unit-20', reason: 'join' }]);
    });

    it('a member who holds the net stays; a room that is not this org\'s on LiveKit is not judged at all', async () => {
        lk.seat('org-key', 'radio-unit-10', String(M.onDuty));
        expect(await judgeJoin(ORG, liveKitRoomName(ORG, 'radio-unit-10'), String(M.onDuty), Date.now())).toMatchObject({ removed: 0, failed: false });
        lk.seat('org-key', 'radio-unit-20', String(M.onDuty));
        await judgeJoin(ORG, liveKitRoomName(OTHER, 'radio-unit-20'), String(M.onDuty), Date.now());
        await judgeJoin(ORG, 'radio-unit-20', String(M.onDuty), Date.now());
        await judgeJoin(ORG, liveKitRoomName(ORG, 'lobby'), String(M.onDuty), Date.now());
        await judgeJoin(ORG, liveKitRoomName(ORG, 'radio-unit-20'), 42 as never, Date.now());
        expect(lk.tried).toEqual([]);
    });
});

describe('unleased: only those with no live lease on that room are judged', () => {
    it('a client that never reported a lease, and no longer holds the net: out, audited', async () => {
        lk.seat('org-key', 'radio-unit-20', String(M.onDuty));
        const out = await checkOrgNets(ORG, 'minute_pass', { judge: 'unleased' });
        expect(out.removed).toBe(1);
        expect(removedFrom('radio-unit-20')).toEqual([String(M.onDuty)]);
        expect(h.audits).toEqual([{ event: 'comms.cut.removed', outcome: 'removed', organizationId: ORG, actorUserId: M.onDuty, targetUserId: M.onDuty, room: 'radio-unit-20', reason: 'minute_pass' }]);
    });

    it('a walker-back on a saved token, with a lapsed row left over: out, and the row goes', async () => {
        seedLease(h.db, M.onDuty, ORG, { talk: 'radio-unit-20' }, -5_000);
        lk.seat('org-key', 'radio-unit-20', String(M.onDuty));
        await checkOrgNets(ORG, 'minute_pass', { judge: 'unleased' });
        expect(removedFrom('radio-unit-20')).toEqual([String(M.onDuty)]);
        expect(h.db.tables.comms_voice_leases).toEqual([]);
    });

    it('with no lease and still holding the net: left alone', async () => {
        lk.seat('org-key', 'radio-unit-10', String(M.onDuty));
        lk.seat('org-key', 'radio-ops', String(M.onDuty));
        const out = await checkOrgNets(ORG, 'minute_pass', { judge: 'unleased' });
        expect(out).toMatchObject({ removed: 0, unreached: 0, unreadable: 0, failed: false });
        expect(lk.tried).toEqual([]);
    });

    it('a live lease on that room is skipped, and the floor is not run for them: their renewal judged them', async () => {
        seedLease(h.db, M.onDuty, ORG, { talk: 'radio-unit-20' });
        lk.seat('org-key', 'radio-unit-20', String(M.onDuty));
        const before = h.db.calls.length;
        const out = await checkOrgNets(ORG, 'minute_pass', { judge: 'unleased' });
        expect(out.removed).toBe(0);
        expect(lk.tried).toEqual([]);
        expect(h.db.calls.slice(before).some(c => c.table === 'organization_bans')).toBe(false);
    });

    it('a live lease on ANOTHER room does not excuse this one', async () => {
        seedLease(h.db, M.onDuty, ORG, { talk: 'radio-ops' });
        lk.seat('org-key', 'radio-unit-20', String(M.onDuty));
        await checkOrgNets(ORG, 'minute_pass', { judge: 'unleased' });
        expect(removedFrom('radio-unit-20')).toEqual([String(M.onDuty)]);
    });
});

describe('`all`: every member with a lease row, then everyone LiveKit lists', () => {
    it('a leased member who lost a net goes too, and the row goes even with LiveKit down', async () => {
        seedLease(h.db, M.onDuty, ORG, { talk: 'radio-unit-20', monitors: ['radio-ops'] });
        lk.seat('org-key', 'radio-unit-20', String(M.onDuty));
        await checkOrgNets(ORG, 'module_off', { judge: 'all' });
        expect(removedFrom('radio-unit-20')).toEqual([String(M.onDuty)]);
        expect(h.db.tables.comms_voice_leases.map(l => l.room)).toEqual(['radio-ops']);

        h.db.tables.comms_voice_leases = [];
        lk.reset();
        lk.down.add('org-key');
        seedLease(h.db, M.onDuty, ORG, { talk: 'radio-unit-20', monitors: ['radio-ops'] });
        const out = await checkOrgNets(ORG, 'module_off', { judge: 'all' });
        expect(h.db.tables.comms_voice_leases.map(l => l.room)).toEqual(['radio-ops']);
        expect(out).toMatchObject({ unreached: 1, failed: false, carrierDown: true });
    });

    it('a suspended org: everyone goes from every room, standing nets included, leased or not', async () => {
        seedLease(h.db, M.onDuty, ORG, { talk: 'radio-ops' });
        lk.seat('org-key', 'radio-ops', String(M.onDuty), String(M.dispatcher));
        h.db.tables.organizations.find(o => o.id === ORG)!.suspended_at = W.isoIn(-1000);
        cache.clear();
        await checkOrgNets(ORG, 'org_suspended', { judge: 'all' });
        expect(lk.in('org-key', 'radio-ops')).toEqual([]);
        expect(h.db.tables.comms_voice_leases).toEqual([]);
    });
});

describe('a shared LiveKit project', () => {
    beforeEach(shareProject);

    it("another org's occupant on a room of the same name is untouched; this org's own who lost it goes", async () => {
        // `radio-dispatch` is both orgs' room. Sharing a project, each org's pass reads the other's people there.
        lk.seat('org-key', 'radio-dispatch', String(M.otherMember), String(M.client));
        const mine = await checkOrgNets(ORG, 'minute_pass', { judge: 'unleased' });
        expect(removedFrom('radio-dispatch')).toEqual([String(M.client)]);
        expect(lk.in('org-key', 'radio-dispatch')).toEqual([String(M.otherMember)]);
        expect(mine.unnamed).toBe(1);
    });

    it("this org's pass never judges another org's room: its row is not this org's", async () => {
        // Their request's net is on the project, and nobody in it can hold it as far as this org can tell.
        lk.seat('org-key', 'radio-req-SR-THEIRS', String(M.client));
        lk.seat('org-key', `op-radio-${W.OP_THEIRS}`, String(M.client));
        const before = h.db.calls.length;
        await checkOrgNets(ORG, 'minute_pass', { judge: 'unleased' });
        expect(lk.tried).toEqual([]);
        expect(h.db.calls.slice(before).some(c => c.table === 'organization_bans')).toBe(false);
    });

    it('a deletion names the room: judged though its row is gone, and another org keeps theirs, with no DeleteRoom', async () => {
        lk.seat('org-key', 'radio-ops', String(M.onDuty), String(M.otherMember));
        seedLease(h.db, M.dispatcher, ORG, { talk: 'radio-ops' });
        h.db.tables.radio_channels = h.db.tables.radio_channels.filter(c => !(c.id === 'ops' && c.organization_id === ORG));

        const out = await checkRoom(ORG, 'radio-ops', 'net_deleted');

        expect(lk.in('org-key', 'radio-ops')).toEqual([String(M.otherMember)]);
        expect(removedFrom('radio-ops')).toEqual([String(M.onDuty)]);
        expect(h.db.tables.comms_voice_leases).toEqual([]);
        expect(lk.deleted).toEqual([]);
        expect(out.unnamed).toBe(1);
    });
});

describe('an identity it cannot name is left alone and counted', () => {
    it('a bot, a recorder, garbage, another operation\'s guest, and a number that is nobody here', async () => {
        lk.seat('org-key', 'radio-ops', 'egress-recorder', 'g-not-hex', '007', opNetIdentityOf(W.OP_SECRET, M.onDuty), '999999');
        const out = await checkOrgNets(ORG, 'minute_pass', { judge: 'unleased' });
        expect(out.unnamed).toBe(5);
        expect(lk.tried).toEqual([]);
        expect(lk.in('org-key', 'radio-ops')).toHaveLength(5);
    });

    it('a removed member still loads in this org, so they can be judged, and go', async () => {
        userRow(M.onDuty).deleted_at = W.isoIn(-1000);
        lk.seat('org-key', 'radio-ops', String(M.onDuty));
        await checkOrgNets(ORG, 'minute_pass', { judge: 'unleased' });
        expect(removedFrom('radio-ops')).toEqual([String(M.onDuty)]);
    });
});

describe("a guest on the host's op net is judged in their own org", () => {
    beforeEach(() => {
        h.db.tables.operation_allied_orgs = [{ id: 1, operation_id: OP_LIVE, organization_id: OTHER, accepted: true }];
    });

    it('an accepted ally holds it; taken off, they are out on the room check, and the audit line is their own org\'s', async () => {
        const guest = opNetIdentityOf(OP_LIVE, M.otherMember);
        lk.seat('org-key', OP_ROOM, guest);
        await checkRoom(ORG, OP_ROOM, 'op_access');
        expect(lk.tried).toEqual([]);

        h.db.tables.operation_allied_orgs = [];
        seedLease(h.db, M.otherMember, OTHER, { talk: OP_ROOM });
        await checkRoom(ORG, OP_ROOM, 'ally_removed');

        expect(lk.removed).toEqual([{ key: 'org-key', room: OP_ROOM, identity: guest }]);
        expect(h.audits[0]).toMatchObject({ event: 'comms.cut.removed', organizationId: OTHER, targetUserId: M.otherMember, reason: 'ally_removed' });
        // Their lease sits in their own org, and goes from there.
        expect(h.db.tables.comms_voice_leases).toEqual([]);
    });

    it('a guest with a live lease in THEIR org is skipped by the pass', async () => {
        const guest = opNetIdentityOf(OP_LIVE, M.otherMember);
        seedLease(h.db, M.otherMember, OTHER, { talk: OP_ROOM });
        lk.seat('org-key', OP_ROOM, guest);
        h.db.tables.operation_allied_orgs = [];
        await checkOrgNets(ORG, 'minute_pass', { judge: 'unleased' });
        expect(lk.tried).toEqual([]);
    });
});

describe('LiveKit down, then up', () => {
    it('no line and no failure, nothing thrown, then the removal lands on the next pass', async () => {
        h.db.tables.settings = h.db.tables.settings.filter(s => s.organization_id === ORG || s.key !== 'radioConfig');
        lk.seat('org-key', 'radio-unit-20', String(M.onDuty));
        lk.down.add('org-key');
        const nowMs = Date.now();

        const down = await runNetChecks(nowMs);
        expect(down).toEqual({ removed: 0, lines: [], failed: false });
        expect(lk.removed).toEqual([]);

        lk.down.clear();
        const up = await runNetChecks(nowMs + 60_000);
        expect(up.failed).toBe(false);
        expect(up.lines).toEqual([{ organizationId: ORG, outcome: 'pruned', count: 1 }]);
        expect(removedFrom('radio-unit-20')).toEqual([String(M.onDuty)]);
    });

    it('a removal LiveKit refuses is no line either: its audit line has it, and it is tried again next minute', async () => {
        h.db.tables.settings = h.db.tables.settings.filter(s => s.organization_id === ORG || s.key !== 'radioConfig');
        lk.seat('org-key', 'radio-unit-20', String(M.onDuty));
        lk.wontRemove.add('org-key');
        const pass = await runNetChecks();
        expect(pass).toEqual({ removed: 0, lines: [], failed: false });
        expect(h.audits.map(a => a.event)).toEqual(['comms.cut.unreached']);
        lk.wontRemove.clear();
        await runNetChecks();
        expect(removedFrom('radio-unit-20')).toEqual([String(M.onDuty)]);
    });

    for (const failure of ['unreachable', 'refused', 'unreadable', 'address_refused'] as const) {
        it(`${failure} is the customer's LiveKit, not our sweep: no line, and the check says it could not ask`, async () => {
            h.db.tables.settings = h.db.tables.settings.filter(s => s.organization_id === ORG || s.key !== 'radioConfig');
            lk.seat('org-key', 'radio-unit-20', String(M.onDuty));
            const { fakeRooms } = await import('./fixtures/fakeLiveKitRooms');
            const real = fakeRooms.listRooms;
            fakeRooms.listRooms = async () => { throw Object.assign(new Error('LiveKit ListRooms failed.'), { failure }); };
            const check = await checkOrgNets(ORG, 'minute_pass', { judge: 'unleased' });
            const pass = await runNetChecks();
            fakeRooms.listRooms = real;
            expect(check).toMatchObject({ removed: 0, failed: false, carrierDown: true });
            expect(pass).toEqual({ removed: 0, lines: [], failed: false });
        });
    }
});

describe('what is ours still says `failed`', () => {
    beforeEach(() => {
        h.db.tables.settings = h.db.tables.settings.filter(s => s.organization_id === ORG || s.key !== 'radioConfig');
        lk.seat('org-key', 'radio-unit-20', String(M.onDuty));
    });
    const FAILED_LINE = { organizationId: ORG, outcome: 'failed', count: 1 };

    it('settings we could not read: one line, and the job says so', async () => {
        h.db.tables.settings.find(s => s.key === 'radioConfig' && s.organization_id === ORG)!.value = 'not an object';
        expect(await runNetChecks()).toEqual({ removed: 0, lines: [FAILED_LINE], failed: true });
    });

    it('the settings read failing at the door of the check: failed, never `carrierDown`', async () => {
        h.db.failNext.push({ table: 'settings', verb: 'select' });
        expect(await checkOrgNets(ORG, 'minute_pass', { judge: 'unleased' })).toMatchObject({ failed: true, carrierDown: false });
    });

    it('MyRSI\'s own bound on a read: more rooms than one read checks', async () => {
        for (let i = 0; i <= MAX_STATUS_ROOMS; i++) lk.seat('org-key', `radio-bulk${i}`, 'someone');
        expect(await runNetChecks()).toEqual({ removed: 0, lines: [FAILED_LINE], failed: true });
    });

    it('the settings read failing at the removal (a check with no listed row): the row goes, it is unreached, and that one is ours', async () => {
        const { fakeRooms } = await import('./fixtures/fakeLiveKitRooms');
        const real = fakeRooms.listParticipants;
        fakeRooms.listParticipants = async (...args) => {
            h.db.failNext.push({ table: 'settings', verb: 'select' });
            return real(...args);
        };
        const check = await checkOrgNets(ORG, 'minute_pass', { judge: 'unleased' });
        fakeRooms.listParticipants = real;
        h.db.failNext.length = 0;
        expect(h.audits.map(a => a.event)).toEqual(['comms.cut.unreached']);
        expect(lk.tried).toEqual([]);
        expect(check).toMatchObject({ removed: 0, unreached: 1, failed: true, carrierDown: false });
    });

    it('in the pass the removal uses the listed row: no settings read at the removal, so a failing one cannot leave it unreached', async () => {
        const { fakeRooms } = await import('./fixtures/fakeLiveKitRooms');
        const real = fakeRooms.listParticipants;
        let settingsAfter = -1;
        fakeRooms.listParticipants = async (...args) => {
            settingsAfter = h.db.calls.filter(c => c.table === 'settings').length;
            h.db.failNext.push({ table: 'settings', verb: 'select' });
            return real(...args);
        };
        const pass = await runNetChecks();
        fakeRooms.listParticipants = real;
        const failLeft = h.db.failNext.filter(f => f.table === 'settings').length;
        h.db.failNext.length = 0;
        expect(h.db.calls.filter(c => c.table === 'settings')).toHaveLength(settingsAfter);
        expect(failLeft).toBe(1);
        expect(h.audits.map(a => a.event)).toEqual(['comms.cut.removed']);
        expect(pass).toEqual({ removed: 1, lines: [{ organizationId: ORG, outcome: 'pruned', count: 1 }], failed: false });
    });

    it('a floor that could not run, one line counting who could not be judged', async () => {
        h.db.tables.roles = h.db.tables.roles.filter(r => r.organization_id !== ORG);
        lk.seat('org-key', 'radio-ops', String(M.dispatcher));
        expect(await runNetChecks()).toEqual({ removed: 0, lines: [{ ...FAILED_LINE, count: 2 }], failed: true });
        expect(lk.tried).toEqual([]);
    });

    it('a room whose list could not be read is `deferred`, never read as empty', async () => {
        h.db.tables.settings = h.db.tables.settings.filter(s => s.organization_id === ORG || s.key !== 'radioConfig');
        lk.seat('org-key', 'radio-unit-20', String(M.onDuty));
        const { fakeRooms } = await import('./fixtures/fakeLiveKitRooms');
        const real = fakeRooms.listParticipants;
        fakeRooms.listParticipants = async () => { throw new Error('LiveKit ListParticipants returned 500.'); };
        const pass = await runNetChecks();
        fakeRooms.listParticipants = real;
        expect(pass.lines).toEqual([{ organizationId: ORG, outcome: 'deferred', count: 1 }]);
        expect(lk.tried).toEqual([]);
    });
});

describe('a database blip cuts nobody here either', () => {
    const READS: Array<[string, Verb]> = [
        ['users', 'select'], ['roles', 'select'], ['organization_bans', 'select'], ['organizations', 'select'], ['units', 'select'],
    ];
    for (const [table, verb] of READS) {
        it(`${table}: nobody is removed, and it says so`, async () => {
            lk.seat('org-key', 'radio-unit-20', String(M.onDuty));
            h.db.failNext.push(...Array.from({ length: 10 }, () => ({ table, verb })));
            const out = await checkOrgNets(ORG, 'minute_pass', { judge: 'unleased' });
            h.db.failNext.length = 0;
            expect(lk.tried).toEqual([]);
            expect(out.removed).toBe(0);
            expect(out.failed || out.unreadable > 0).toBe(true);
        });
    }

    it('an unplaced Client role: the whole pass is unreadable, and nobody goes', async () => {
        h.db.tables.roles = h.db.tables.roles.filter(r => r.organization_id !== ORG);
        lk.seat('org-key', 'radio-unit-20', String(M.onDuty));
        lk.seat('org-key', 'radio-ops', String(M.dispatcher));
        const out = await checkOrgNets(ORG, 'minute_pass', { judge: 'unleased' });
        expect(lk.tried).toEqual([]);
        expect(out.unreadable).toBe(2);
    });

    it('whose room it is could not be read: nobody is judged, and it says so', async () => {
        lk.seat('org-key', 'radio-unit-20', String(M.onDuty));
        h.db.failNext.push({ table: 'units', verb: 'select' });
        const out = await checkOrgNets(ORG, 'minute_pass', { judge: 'unleased' });
        expect(out.failed).toBe(true);
        expect(lk.tried).toEqual([]);
    });
});

describe('the pass: every org with a LiveKit, rotated, four at a time, and a budget', () => {
    const extraOrg = (n: number): string => `cccccccc-0000-4000-8000-${String(n).padStart(12, '0')}`;
    const seedOrgs = (n: number): string[] => {
        const orgs = Array.from({ length: n }, (_, i) => extraOrg(i + 1));
        for (const org of orgs) {
            h.db.tables.organizations.push(W.org(org));
            h.db.tables.settings.push({ organization_id: org, key: 'radioConfig', value: { channelName: 'dispatch', url: W.LK_URL, apiKey: `key-${org}`, apiSecret: 's' } });
        }
        return orgs;
    };

    it('no work is started after the budget: the rest are `deferred`, one line each, and nothing is read for them', async () => {
        const base = Date.now();
        let offset = 0;
        const orgs = seedOrgs(8);
        vi.spyOn(Date, 'now').mockImplementation(() => base + offset);
        // LiveKit's list takes its time: the clock moves while it is out, so every worker that started has asked for it by then.
        lk.onListRooms = () => { queueMicrotask(() => { offset = NET_CHECK_BUDGET_MS + 1; }); };

        const pass = await runNetChecks(0);

        const deferred = pass.lines.filter(l => l.outcome === 'deferred').map(l => l.organizationId);
        // Four started together; the budget ran out under them; the other six of the ten wait.
        expect(deferred).toHaveLength(6);
        for (const org of deferred) expect([...orgs, ORG, OTHER]).toContain(org);
    });

    it('the budget holds between one org\'s rooms too: a room reached past it is `deferred`, nobody in it judged', async () => {
        h.db.tables.settings = h.db.tables.settings.filter(s => s.organization_id === ORG || s.key !== 'radioConfig');
        lk.seat('org-key', 'radio-unit-20', String(M.onDuty));
        const base = Date.now();
        let offset = 0;
        vi.spyOn(Date, 'now').mockImplementation(() => base + offset);
        // The org started inside the budget; it ran out while its rooms were being read.
        lk.onListRooms = () => { offset = NET_CHECK_BUDGET_MS + 1; };

        const pass = await runNetChecks(0);

        expect(lk.tried).toEqual([]);
        expect(removedFrom('radio-unit-20')).toEqual([]);
        expect(pass.lines).toEqual([{ organizationId: ORG, outcome: 'deferred', count: 1 }]);
    });

    it('the next pass starts at the first org the pass before did not reach, so the orgs the budget left go first', async () => {
        const all = [...seedOrgs(8), ORG, OTHER].sort();
        const keyOf = (org: string): string => (org === ORG ? 'org-key' : org === OTHER ? 'their-key' : `key-${org}`);
        const base = Date.now();
        let offset = 0;
        vi.spyOn(Date, 'now').mockImplementation(() => base + offset);
        const asked = async (nowMs: number): Promise<string[]> => {
            const keys: string[] = [];
            offset = 0;
            // The clock moves while LiveKit's list is out (as in the budget test above).
            lk.onListRooms = (key) => { keys.push(key); queueMicrotask(() => { offset = NET_CHECK_BUDGET_MS + 1; }); };
            await runNetChecks(nowMs);
            return keys.sort();
        };
        // Four start together, then the budget is spent: four a pass, in org id order round the list.
        expect(await asked(0)).toEqual(all.slice(0, 4).map(keyOf).sort());
        expect(await asked(60_000)).toEqual(all.slice(4, 8).map(keyOf).sort());
        expect(await asked(120_000)).toEqual([...all.slice(8), ...all.slice(0, 2)].map(keyOf).sort());
        // A restart starts from the first org again.
        netCheckPlaces.reset();
        expect(await asked(180_000)).toEqual(all.slice(0, 4).map(keyOf).sort());
    });

    it('the pass is `unleased`: a member with a live lease stays until their renewal judges them', async () => {
        h.db.tables.settings = h.db.tables.settings.filter(s => s.organization_id === ORG || s.key !== 'radioConfig');
        seedLease(h.db, M.onDuty, ORG, { talk: 'radio-unit-20' });
        lk.seat('org-key', 'radio-unit-20', String(M.onDuty));
        const pass = await runNetChecks();
        expect(pass).toEqual({ removed: 0, lines: [], failed: false });
        expect(lk.tried).toEqual([]);
        expect(h.db.tables.comms_voice_leases).toHaveLength(1);
    });

    it('a failed read of the org list says so and touches nobody', async () => {
        lk.seat('org-key', 'radio-unit-20', String(M.onDuty));
        h.db.failNext.push({ table: 'settings', verb: 'select' });
        expect(await runNetChecks()).toEqual({ removed: 0, lines: [], failed: true });
        expect(lk.tried).toEqual([]);
    });

    // 16.0.6: each org is judged from its listed row, so an idle pass costs the listing's read and no settings read per org. Before:
    // 2 + L (one radioConfig read per org with a LiveKit). Wave 5: the first page carries its exact count, so a page holding every
    // org is the whole listing (one read, was two: the page, then the empty page).
    for (const extra of [0, 1, 40]) {
        it(`one pass costs 1 settings read whatever the org count (${extra + 2} orgs with a LiveKit), and nothing else when idle`, async () => {
            const orgs = [...seedOrgs(extra), ORG, OTHER];
            const keys: string[] = [];
            lk.onListRooms = (key) => { keys.push(key); };
            const before = h.db.calls.length;
            const pass = await runNetChecks();
            const calls = h.db.calls.slice(before);
            expect(pass).toEqual({ removed: 0, lines: [], failed: false });
            // Every org was still checked (its own LiveKit asked once): the saving is the settings reads, never a skipped org.
            expect(keys).toHaveLength(orgs.length);
            expect(new Set(keys).size).toBe(orgs.length);
            expect(calls.filter(c => c.table === 'settings')).toHaveLength(1);
            // Idle: no room is open, so the listing is the whole pass.
            expect(calls).toHaveLength(1);
        });
    }

    it('an org that is not set up (fields left empty) is judged from its listed row: no read, no LiveKit call, no line', async () => {
        h.db.tables.settings.find(s => s.organization_id === OTHER && s.key === 'radioConfig')!.value = { channelName: 'dispatch', url: '', apiKey: '', apiSecret: '' };
        const keys: string[] = [];
        lk.onListRooms = (key) => { keys.push(key); };
        const before = h.db.calls.length;
        expect(await runNetChecks()).toEqual({ removed: 0, lines: [], failed: false });
        expect(h.db.calls.slice(before).filter(c => c.table === 'settings')).toHaveLength(1);
        expect(keys).toEqual(['org-key']);
    });

    it('a malformed listed row is still unreadable: `failed`, and its LiveKit is never asked', async () => {
        h.db.tables.settings.find(s => s.organization_id === OTHER && s.key === 'radioConfig')!.value = ['not', 'an', 'object'];
        const keys: string[] = [];
        lk.onListRooms = (key) => { keys.push(key); };
        expect(await runNetChecks()).toEqual({ removed: 0, lines: [{ organizationId: OTHER, outcome: 'failed', count: 1 }], failed: true });
        expect(keys).toEqual(['org-key']);
    });

    it('a failed second page of the listing still fails the whole pass: nobody is checked from part of the orgs', async () => {
        seedOrgs(3);
        const { NET_CHECK_PAGE } = await import('../lib/commsCut');
        expect(NET_CHECK_PAGE).toBe(500);
        // The server's max-rows trims the first page below its count, so the listing reads on; that second page fails.
        h.db.maxRows = 2;
        let reads = 0;
        const keys: string[] = [];
        lk.onListRooms = (key) => { keys.push(key); };
        const client = h.db.client as { from: (table: string) => unknown };
        const realFrom = client.from.bind(client);
        vi.spyOn(client, 'from').mockImplementation((table: string) => {
            if (table === 'settings' && ++reads === 2) h.db.failNext.push({ table: 'settings', verb: 'select' });
            return realFrom(table);
        });
        const before = h.db.calls.length;
        expect(await runNetChecks()).toEqual({ removed: 0, lines: [], failed: true });
        expect(reads).toBe(2);
        expect(h.db.failNext).toEqual([]);
        expect(h.db.calls.slice(before).filter(c => c.table === 'settings')).toHaveLength(2);
        expect(keys).toEqual([]);
    });

    it('its listing reads the org id and the settings value (still encrypted, decrypted per org at its turn), nothing else', async () => {
        await runNetChecks();
        const list = h.db.calls.filter(c => c.table === 'settings' && c.filters.some(f => f[1] === 'key' && f[2] === 'radioConfig') && !c.filters.some(f => f[1] === 'organization_id' && f[0] === 'eq'));
        expect(list.length).toBeGreaterThan(0);
        expect(list.every(c => c.columns === 'organization_id, value')).toBe(true);
    });
});

describe('comms_lapse carries it: the third half, its lines, its independence', () => {
    it('one count line per org, subject comms_net_check, and no line when nothing happened', async () => {
        lk.seat('org-key', 'radio-unit-20', String(M.onDuty));
        const out = await runCommsLapse();
        expect(out.netChecksRemoved).toBe(1);
        const lines = h.db.tables.sweep_actions.map(l => ({ org: l.organization_id, job: l.job, subject: l.subject, record: l.record_id, outcome: l.outcome, count: l.count }));
        expect(lines).toEqual([{ org: ORG, job: 'comms_lapse', subject: 'comms_net_check', record: null, outcome: 'pruned', count: 1 }]);
    });

    it('a pass that fails never stops the orders or the leases, and they never stop it', async () => {
        seedLease(h.db, M.onDuty, ORG, { talk: 'radio-ops' }, -2_000);
        // The org list: the only read here the pass alone makes.
        h.db.failNext.push({ table: 'settings', verb: 'select' });
        const out = await runCommsLapse();
        expect(out).toMatchObject({ leasesDeleted: 1, failed: true, netChecksRemoved: 0 });
        lk.seat('org-key', 'radio-unit-20', String(M.onDuty));
        h.db.failNext.push({ table: 'comms_moves', verb: 'select' }, { table: 'comms_voice_leases', verb: 'delete' });
        const again = await runCommsLapse();
        expect(again).toMatchObject({ failed: true, netChecksRemoved: 1 });
    });
});

// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { FakeVoiceDb, Row, Verb } from './fixtures/commsVoiceDb';

// =============================================================================
// The cut: lib/commsCut.ts cutOffNets and the floor it judges with, over the constraint-true fake with the real lib/radio.ts
// floor, the real office and clearance reads and a fake LiveKit (a project is its API key). What this pins.
//   - only what was lost goes: the rows and the LiveKit rooms; what they still hold keeps talking;
//   - the identities: their id on a plain net, the shared one first on an op net, a host member's other one on a 404, an ally's
//     only the shared one; the HOST's keys for a guest; a 404 is success;
//   - it never throws, and LiveKit down never saves a row: the row goes, an audit line says it could not be told;
//   - EACH floor read failing cuts nobody, and an org whose Client role cannot be placed cuts nobody at all;
//   - the floor's gains: a removed member, an active ban, a Client responder, a suspended org (the member's own, the host's);
//     over the member cap is no cut;
//   - the door (lib/db/commsCutSignal.ts): the real one here, never throwing, four at a time.
// =============================================================================

vi.unmock('../lib/db/commsCutSignal.js');

const h = vi.hoisted(() => ({
    db: null as unknown as FakeVoiceDb,
    audits: [] as Array<Record<string, unknown>>,
    infos: [] as Array<{ msg: string; fields: Record<string, unknown> }>,
    platformBans: new Set<string>(),
    platformDown: false,
}));
vi.mock('../lib/db/platformBanList.js', () => ({
    platformBanned: async (id: string | null | undefined) => {
        if (h.platformDown) throw new Error('could not tell');
        return !!id && h.platformBans.has(id);
    },
    forgetPlatformBans: () => undefined,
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
vi.mock('../lib/log.js', async (importOriginal) => {
    const real = await importOriginal<typeof import('../lib/log.js')>();
    const spy = {
        debug: () => undefined, warn: () => undefined, error: () => undefined,
        info: (msg: string, fields: Record<string, unknown> = {}) => { h.infos.push({ msg, fields }); },
        child: () => spy,
    };
    return { ...real, log: spy };
});

const { cutOffNets } = await import('../lib/commsCut');
const { listVoiceNets, NETS_UNREADABLE_WORDS } = await import('../lib/db/commsHear');
const { persistSecurityEvent } = await import('../lib/db/platform');
const { judgeRoom, judgeMemo, generateRadioToken, generateOpRadioToken } = await import('../lib/radio');
const { SecurityDenial } = await import('../lib/errors');
const { signalCutOff, signalRoomCheck, signalOrgCheck } = await import('../lib/db/commsCutSignal');
const { opNetIdentityOf } = await import('../lib/db/opGuests');
const { cache } = await import('../lib/cache');
const { lk } = await import('./fixtures/fakeLiveKitRooms');
const W = await import('./fixtures/commsVoiceWorld');
const { ORG, OTHER, OP_LIVE, M, R, STAFF, seedWorld, seedLease } = W;

const OP_ROOM = `op-radio-${OP_LIVE}`;
const leasesOf = (id: number, org: string = ORG): string[] =>
    (h.db.tables.comms_voice_leases ?? []).filter(l => l.user_id === id && l.organization_id === org).map(l => String(l.room)).sort();
const userRow = (id: number): Row => h.db.tables.users.find(u => u.id === id)!;

beforeEach(() => {
    seedWorld(h.db);
    cache.clear();
    lk.reset();
    h.audits = [];
    h.infos = [];
    h.platformBans.clear();
    h.platformDown = false;
});
afterEach(() => {
    vi.useRealTimers();
});

describe('only what was lost goes', () => {
    it('moved out of a unit: the unit net goes, the standing net stays and keeps talking', async () => {
        seedLease(h.db, M.onDuty, ORG, { talk: 'radio-ops', monitors: ['radio-unit-10'] });
        lk.seat('org-key', 'radio-unit-10', String(M.onDuty));
        lk.seat('org-key', 'radio-ops', String(M.onDuty));
        userRow(M.onDuty).unit_id = 20;

        const out = await cutOffNets(ORG, M.onDuty, 'unit_move');

        expect(out).toEqual({ cut: ['radio-unit-10'], unreached: [], unreadable: [] });
        expect(leasesOf(M.onDuty)).toEqual(['radio-ops']);
        expect(lk.in('org-key', 'radio-unit-10')).toEqual([]);
        expect(lk.in('org-key', 'radio-ops')).toEqual([String(M.onDuty)]);
    });

    it('holding everything still cuts nothing: no write, no LiveKit call, no audit', async () => {
        seedLease(h.db, M.onDuty, ORG, { talk: 'radio-unit-10', monitors: ['radio-ops'] });
        const before = h.db.writes('comms_voice_leases').length;
        expect(await cutOffNets(ORG, M.onDuty, 'unit_move')).toEqual({ cut: [], unreached: [], unreadable: [] });
        expect(h.db.writes('comms_voice_leases').length).toBe(before);
        expect(lk.tried).toEqual([]);
        expect(h.audits).toEqual([]);
    });

    it('a lapsed row is still judged and goes: a cut reads every row they hold', async () => {
        seedLease(h.db, M.onDuty, ORG, { talk: 'radio-unit-10' }, -5_000);
        lk.seat('org-key', 'radio-unit-10', String(M.onDuty));
        userRow(M.onDuty).unit_id = 20;
        const out = await cutOffNets(ORG, M.onDuty, 'unit_move');
        expect(out.cut).toEqual(['radio-unit-10']);
        expect(leasesOf(M.onDuty)).toEqual([]);
    });

    it('the talk net going clears the write-through; a monitored net going leaves it', async () => {
        seedLease(h.db, M.onDuty, ORG, { talk: 'radio-ops', monitors: ['radio-unit-10'] });
        userRow(M.onDuty).voice_channel_name = 'radio-ops';
        userRow(M.onDuty).unit_id = 20;
        await cutOffNets(ORG, M.onDuty, 'unit_move');
        expect(userRow(M.onDuty).voice_channel_name).toBe('radio-ops');

        h.db.tables.comms_voice_leases = [];
        seedLease(h.db, M.onDuty, ORG, { talk: 'radio-unit-10', monitors: ['radio-ops'] });
        userRow(M.onDuty).voice_channel_name = 'radio-unit-10';
        await cutOffNets(ORG, M.onDuty, 'unit_move');
        expect(userRow(M.onDuty).voice_channel_name).toBeNull();
    });
});

describe('the audit line, and the point lanes C and D add theirs', () => {
    it('a landed removal writes comms.cut.removed, ids only', async () => {
        seedLease(h.db, M.onDuty, ORG, { talk: 'radio-unit-10' });
        lk.seat('org-key', 'radio-unit-10', String(M.onDuty));
        userRow(M.onDuty).unit_id = 20;
        await cutOffNets(ORG, M.onDuty, 'unit_move');
        expect(h.audits).toEqual([{ event: 'comms.cut.removed', outcome: 'removed', organizationId: ORG, actorUserId: M.onDuty, targetUserId: M.onDuty, room: 'radio-unit-10', reason: 'unit_move' }]);
    });

    it('every member cut in one minute keeps their own row in the table the operator reads, across orgs', async () => {
        // The persistence sink's dedupe keys on event, actor and IP for a minute; no actor would make these one row.
        seedLease(h.db, M.onDuty, ORG, { talk: 'radio-unit-10' });
        lk.seat('org-key', 'radio-unit-10', String(M.onDuty));
        userRow(M.onDuty).unit_id = 20;
        await cutOffNets(ORG, M.onDuty, 'unit_move');
        seedLease(h.db, M.offDuty, ORG, { talk: 'radio-unit-10' });
        lk.seat('org-key', 'radio-unit-10', String(M.offDuty));
        userRow(M.offDuty).unit_id = 20;
        await cutOffNets(ORG, M.offDuty, 'unit_move');
        seedLease(h.db, M.otherMember, OTHER, { talk: 'radio-unit-90' });
        lk.seat('their-key', 'radio-unit-90', String(M.otherMember));
        userRow(M.otherMember).unit_id = null;
        await cutOffNets(OTHER, M.otherMember, 'unit_move');

        expect(h.audits.map(a => a.targetUserId)).toEqual([M.onDuty, M.offDuty, M.otherMember]);
        h.db.calls.length = 0;
        for (const line of h.audits) await persistSecurityEvent(line as Parameters<typeof persistSecurityEvent>[0]);
        expect(h.db.calls.filter(c => c.table === 'security_events' && c.verb === 'insert')).toHaveLength(3);
    });

    it('afterCut runs once per member cut, naming the rooms; a member who lost nothing does not reach it', async () => {
        const cutLines = () => h.infos.filter(i => /taken off their nets/.test(i.msg));
        seedLease(h.db, M.onDuty, ORG, { talk: 'radio-unit-10' });
        await cutOffNets(ORG, M.onDuty, 'unit_move');
        expect(cutLines()).toEqual([]);
        userRow(M.onDuty).unit_id = 20;
        await cutOffNets(ORG, M.onDuty, 'unit_move');
        expect(cutLines()).toHaveLength(1);
        expect(cutLines()[0].fields).toMatchObject({ organizationId: ORG, userId: M.onDuty, rooms: 1, reason: 'unit_move' });
    });
});

describe('identities and keys', () => {
    beforeEach(() => {
        // Their clearance falls below the operation's, so the op net is lost.
        h.db.tables.operations.find(o => o.id === OP_LIVE)!.clearance_level = 3;
    });

    it('a host member on a shared op net: the shared identity first', async () => {
        h.db.tables.operation_allied_orgs = [{ id: 1, operation_id: OP_LIVE, organization_id: OTHER, accepted: true }];
        seedLease(h.db, M.onDuty, ORG, { talk: OP_ROOM });
        const shared = opNetIdentityOf(OP_LIVE, M.onDuty);
        lk.seat('org-key', OP_ROOM, shared);
        const out = await cutOffNets(ORG, M.onDuty, 'op_access');
        expect(out.cut).toEqual([OP_ROOM]);
        expect(lk.tried.map(t => t.identity)).toEqual([shared]);
        expect(lk.in('org-key', OP_ROOM)).toEqual([]);
    });

    it("a host member's token minted before the op was shared: the other identity on a 404", async () => {
        h.db.tables.operation_allied_orgs = [{ id: 1, operation_id: OP_LIVE, organization_id: OTHER, accepted: false }];
        seedLease(h.db, M.onDuty, ORG, { talk: OP_ROOM });
        lk.seat('org-key', OP_ROOM, String(M.onDuty));
        const out = await cutOffNets(ORG, M.onDuty, 'op_access');
        expect(out.cut).toEqual([OP_ROOM]);
        expect(lk.tried.map(t => t.identity)).toEqual([opNetIdentityOf(OP_LIVE, M.onDuty), String(M.onDuty)]);
        expect(lk.in('org-key', OP_ROOM)).toEqual([]);
    });

    it("an ally's guest: the HOST's LiveKit and keys, only the shared identity, never their own id", async () => {
        h.db.tables.operation_allied_orgs = [{ id: 1, operation_id: OP_LIVE, organization_id: OTHER, accepted: true }];
        seedLease(h.db, M.otherMember, OTHER, { talk: OP_ROOM });
        lk.seat('org-key', OP_ROOM, opNetIdentityOf(OP_LIVE, M.otherMember));
        // A second copy on their own project must never be touched: the operation's net lives on the host's.
        lk.seat('their-key', OP_ROOM, String(M.otherMember));

        const out = await cutOffNets(OTHER, M.otherMember, 'ally_removed');

        expect(out.cut).toEqual([OP_ROOM]);
        expect(lk.tried).toEqual([{ key: 'org-key', room: OP_ROOM, identity: opNetIdentityOf(OP_LIVE, M.otherMember) }]);
        expect(lk.in('their-key', OP_ROOM)).toEqual([String(M.otherMember)]);
        expect(leasesOf(M.otherMember, OTHER)).toEqual([]);
    });

    it('a 404 is success: not in the room is the outcome wanted, with no line saying they were removed', async () => {
        seedLease(h.db, M.onDuty, ORG, { talk: 'radio-unit-10' });
        userRow(M.onDuty).unit_id = 20;
        const out = await cutOffNets(ORG, M.onDuty, 'unit_move');
        expect(out).toEqual({ cut: ['radio-unit-10'], unreached: [], unreadable: [] });
        expect(h.audits).toEqual([]);
    });

    it('no LiveKit set up: the row goes and nobody is called', async () => {
        h.db.tables.settings = h.db.tables.settings.filter(s => s.key !== 'radioConfig');
        seedLease(h.db, M.onDuty, ORG, { talk: 'radio-unit-10' });
        userRow(M.onDuty).unit_id = 20;
        const out = await cutOffNets(ORG, M.onDuty, 'unit_move');
        expect(out.cut).toEqual(['radio-unit-10']);
        expect(lk.tried).toEqual([]);
    });
});

describe('LiveKit down: the change never fails, and the row goes at once', () => {
    it('unreached: the row is gone, an audit line says so with no upstream text, and it never throws', async () => {
        seedLease(h.db, M.onDuty, ORG, { talk: 'radio-unit-10', monitors: ['radio-ops'] });
        lk.seat('org-key', 'radio-unit-10', String(M.onDuty));
        lk.down.add('org-key');
        userRow(M.onDuty).unit_id = 20;

        const out = await cutOffNets(ORG, M.onDuty, 'unit_move');

        expect(out).toEqual({ cut: [], unreached: ['radio-unit-10'], unreadable: [] });
        expect(leasesOf(M.onDuty)).toEqual(['radio-ops']);
        expect(h.audits).toEqual([{ event: 'comms.cut.unreached', outcome: 'unreached', organizationId: ORG, actorUserId: M.onDuty, targetUserId: M.onDuty, room: 'radio-unit-10', reason: 'unit_move' }]);
    });

    it('unreadable LiveKit settings are unreached too, never success', async () => {
        seedLease(h.db, M.onDuty, ORG, { talk: 'radio-unit-10' });
        userRow(M.onDuty).unit_id = 20;
        h.db.tables.settings.find(s => s.key === 'radioConfig' && s.organization_id === ORG)!.value = 'not an object';
        const out = await cutOffNets(ORG, M.onDuty, 'unit_move');
        expect(out.unreached).toEqual(['radio-unit-10']);
        expect(h.audits.map(a => a.event)).toEqual(['comms.cut.unreached']);
    });

    it('a failed row delete still tells LiveKit, and never throws', async () => {
        seedLease(h.db, M.onDuty, ORG, { talk: 'radio-unit-10' });
        lk.seat('org-key', 'radio-unit-10', String(M.onDuty));
        userRow(M.onDuty).unit_id = 20;
        h.db.failNext.push({ table: 'comms_voice_leases', verb: 'delete' });
        const out = await cutOffNets(ORG, M.onDuty, 'unit_move');
        expect(out.cut).toEqual(['radio-unit-10']);
        expect(lk.in('org-key', 'radio-unit-10')).toEqual([]);
    });

    it('never throws on anything it is handed', async () => {
        await expect(cutOffNets('', M.onDuty, 'unit_move')).resolves.toEqual({ cut: [], unreached: [], unreadable: [] });
        await expect(cutOffNets(ORG, -1, 'unit_move')).resolves.toEqual({ cut: [], unreached: [], unreadable: [] });
        await expect(cutOffNets(ORG, 1.5, 'unit_move')).resolves.toEqual({ cut: [], unreached: [], unreadable: [] });
        h.db.failNext.push({ table: 'comms_voice_leases', verb: 'select' });
        await expect(cutOffNets(ORG, M.onDuty, 'unit_move')).resolves.toEqual({ cut: [], unreached: [], unreadable: [] });
    });
});

/** A member who would be CUT off every room here if a failed read read as a refusal, and whose every read is reached. */
function seatOnEveryKindOfNet(): void {
    // Unit, request (a responder), standing, op: every branch of the floor runs for this member.
    seedLease(h.db, M.onDuty, ORG, { talk: 'radio-unit-10', monitors: ['radio-req-SR-OPEN01', 'radio-ops', OP_ROOM] });
    for (const room of ['radio-unit-10', 'radio-req-SR-OPEN01', 'radio-ops', OP_ROOM]) lk.seat('org-key', room, String(M.onDuty));
}

describe('a database blip cuts nobody: each floor read failing', () => {
    // The last column: the read behind every room, so EVERY room is unreadable (read as "held" it would pass silently).
    const READS: Array<[string, string, Verb, boolean]> = [
        ['the member', 'users', 'select', true],
        ['the Client role', 'roles', 'select', true],
        ['the ban', 'organization_bans', 'select', true],
        ['the org gate', 'organizations', 'select', true],
        ['the office policy', 'office_grant_policy', 'select', true],
        ['the unit', 'units', 'select', false],
        ['the request', 'service_requests', 'select', false],
        ['the responder row', 'request_responders', 'select', false],
        ['the channel', 'radio_channels', 'select', false],
        ['the operation', 'operations', 'select', false],
    ];

    for (const [what, table, verb, everyRoom] of READS) {
        it(`${what} (${table}): nothing is cut, no row goes, LiveKit is not called`, async () => {
            seatOnEveryKindOfNet();
            const before = leasesOf(M.onDuty);
            // Keep failing for as many reads as the walk makes of this table: the read fails however often it is tried.
            const armed = Array.from({ length: 40 }, () => ({ table, verb }));
            h.db.failNext.push(...armed);

            const out = await cutOffNets(ORG, M.onDuty, 'role_change');
            h.db.failNext.length = 0;

            // The read was really reached: a table this test never touched would prove nothing.
            expect(h.db.calls.some(c => c.table === table && c.verb === verb), `${table} was read`).toBe(true);
            expect(out.cut).toEqual([]);
            expect(out.unreached).toEqual([]);
            expect(out.unreadable.length).toBeGreaterThan(0);
            if (everyRoom) expect([...out.unreadable].sort()).toEqual(before);
            expect(leasesOf(M.onDuty)).toEqual(before);
            expect(lk.tried).toEqual([]);
            expect(h.audits).toEqual([]);
        });
    }

    it('a mint on the same failures refuses, in the words that say try again', async () => {
        for (const table of ['users', 'organization_bans', 'organizations', 'units', 'radio_channels']) {
            cache.clear();
            h.db.failNext.length = 0;
            h.db.failNext.push(...Array.from({ length: 10 }, () => ({ table, verb: 'select' as Verb })));
            await expect(generateRadioToken(String(M.onDuty), table === 'units' ? 'radio-unit-10' : 'radio-ops', ORG), table).rejects.toThrow(/couldn't read the radio/);
        }
        h.db.failNext.length = 0;
    });

    it('the allied row, read for a guest: nothing is cut', async () => {
        h.db.tables.operation_allied_orgs = [{ id: 1, operation_id: OP_LIVE, organization_id: OTHER, accepted: true }];
        seedLease(h.db, M.otherMember, OTHER, { talk: OP_ROOM });
        h.db.failNext.push(...Array.from({ length: 5 }, () => ({ table: 'operation_allied_orgs', verb: 'select' as Verb })));
        const out = await cutOffNets(OTHER, M.otherMember, 'role_change');
        h.db.failNext.length = 0;
        expect(out).toEqual({ cut: [], unreached: [], unreadable: [OP_ROOM] });
        expect(leasesOf(M.otherMember, OTHER)).toEqual([OP_ROOM]);
    });

    it('the host org gate, for a guest: nothing is cut', async () => {
        h.db.tables.operation_allied_orgs = [{ id: 1, operation_id: OP_LIVE, organization_id: OTHER, accepted: true }];
        seedLease(h.db, M.otherMember, OTHER, { talk: OP_ROOM });
        // Their own org gate answers (cached), then the host's read fails.
        await judgeRoom(OTHER, M.otherMember, 'radio-dispatch', judgeMemo());
        cache.invalidate(`org_enforcement:${ORG}`);
        h.db.tables.organizations = h.db.tables.organizations.filter(o => o.id !== ORG);
        const out = await cutOffNets(OTHER, M.otherMember, 'role_change');
        expect(out.cut).toEqual([]);
        expect(out.unreadable).toEqual([OP_ROOM]);
    });

    it("the Operations switch, read on its own: nothing is cut (a mint folds it into off)", async () => {
        seedLease(h.db, M.onDuty, ORG, { talk: OP_ROOM });
        // The org gate is held for 15 s, so only the switch's own read is left to fail.
        await judgeRoom(ORG, M.onDuty, OP_ROOM, judgeMemo());
        cache.invalidate(`org_features:${ORG}`);
        h.db.failNext.push({ table: 'organizations', verb: 'select' });
        const out = await cutOffNets(ORG, M.onDuty, 'module_off');
        h.db.failNext.length = 0;
        expect(out).toEqual({ cut: [], unreached: [], unreadable: [OP_ROOM] });
        expect(leasesOf(M.onDuty)).toEqual([OP_ROOM]);
        // The switch read off, and readable: the net really is lost.
        h.db.tables.organizations = [W.org(ORG, { features: { operations: { enabled: false } } }), W.org(OTHER)];
        cache.clear();
        expect((await cutOffNets(ORG, M.onDuty, 'module_off')).cut).toEqual([OP_ROOM]);
    });

    it("an id that is not a uuid is no such operation, refused in the net's one set of words, not a fault", async () => {
        seedLease(h.db, M.onDuty, ORG, { talk: OP_ROOM });
        const { generateOpRadioToken } = await import('../lib/radio');
        h.db.failNext.push({ table: 'operations', verb: 'select', error: { code: '22P02', message: 'invalid input syntax for type uuid' } });
        await expect(generateOpRadioToken(String(M.onDuty), 'not-a-uuid', ORG)).rejects.toThrow("You are not authorized to join this operation's radio.");
        // Any other failure is a fault, in the floor's words.
        h.db.failNext.push({ table: 'operations', verb: 'select' });
        await expect(generateOpRadioToken(String(M.onDuty), OP_LIVE, ORG)).rejects.toThrow(/couldn't read the radio/);
    });

    it('the seats, read while offices grant: nothing is cut, though the role alone would lose the net', async () => {
        h.db.tables.office_grant_policy = [{ organization_id: ORG, grants_enabled: true, released: ['comms:manage'], updated_at: W.isoIn(-1000) }];
        h.db.tables.settings.push({ organization_id: ORG, key: 'governmentsConfig', value: { enabled: true } });
        seedLease(h.db, M.onDuty, ORG, { talk: 'radio-unit-20' });
        // A failed seat read would read as role grants only, and role grants alone refuse unit 20.
        h.db.failNext.push({ table: 'government_position_holders', verb: 'select' });
        const out = await cutOffNets(ORG, M.onDuty, 'office_grant');
        expect(h.db.calls.some(c => c.table === 'government_position_holders')).toBe(true);
        expect(out).toEqual({ cut: [], unreached: [], unreadable: ['radio-unit-20'] });
        expect(leasesOf(M.onDuty)).toEqual(['radio-unit-20']);
        // The same read answering, and holding no seat: the net really is lost.
        expect((await cutOffNets(ORG, M.onDuty, 'office_grant')).cut).toEqual(['radio-unit-20']);
    });

    it("the Government switch, read while the org's policy is on: nothing is cut", async () => {
        h.db.tables.office_grant_policy = [{ organization_id: ORG, grants_enabled: true, released: ['comms:manage'], updated_at: W.isoIn(-1000) }];
        seedLease(h.db, M.onDuty, ORG, { talk: 'radio-unit-20' });
        h.db.failNext.push(...Array.from({ length: 5 }, () => ({ table: 'settings', verb: 'select' as Verb })));
        const out = await cutOffNets(ORG, M.onDuty, 'office_grant');
        h.db.failNext.length = 0;
        expect(out.cut).toEqual([]);
        expect(out.unreadable).toEqual(['radio-unit-20']);
    });

    describe('the clearance lapse, past a year from the earliest floor', () => {
        beforeEach(() => {
            vi.useFakeTimers({ now: Date.parse('2028-11-05T00:00:00Z'), toFake: ['Date'] });
            seedWorld(h.db);
            h.db.tables.operations.find(o => o.id === OP_LIVE)!.clearance_level = 5;
            seedLease(h.db, M.cleared, ORG, { talk: OP_ROOM });
            lk.seat('org-key', OP_ROOM, String(M.cleared));
        });

        it('the floor read failing cuts nobody (a mint would read it as lapsed)', async () => {
            h.db.failNext.push(...Array.from({ length: 5 }, () => ({ table: 'release_notices', verb: 'select' as Verb })));
            const out = await cutOffNets(ORG, M.cleared, 'clearance');
            h.db.failNext.length = 0;
            expect(h.db.calls.some(c => c.table === 'release_notices')).toBe(true);
            expect(out).toEqual({ cut: [], unreached: [], unreadable: [OP_ROOM] });
            expect(lk.tried).toEqual([]);
        });

        it('the ladder read failing cuts nobody (a mint would read it as no clearance)', async () => {
            h.db.failNext.push(...Array.from({ length: 5 }, () => ({ table: 'security_clearances', verb: 'select' as Verb })));
            const out = await cutOffNets(ORG, M.cleared, 'clearance');
            h.db.failNext.length = 0;
            expect(h.db.calls.some(c => c.table === 'security_clearances')).toBe(true);
            expect(out).toEqual({ cut: [], unreached: [], unreadable: [OP_ROOM] });
        });

        it('with the reads answering, a lapsed clearance DOES lose the net (the failures above are not simply "never cut")', async () => {
            const out = await cutOffNets(ORG, M.cleared, 'clearance');
            expect(out.cut).toEqual([OP_ROOM]);
            expect(lk.in('org-key', OP_ROOM)).toEqual([]);
        });
    });

    it('with the same reads answering, this member really does lose a net (the table above is not vacuous)', async () => {
        seatOnEveryKindOfNet();
        userRow(M.onDuty).unit_id = 20;
        const out = await cutOffNets(ORG, M.onDuty, 'role_change');
        expect(out.cut).toEqual(['radio-unit-10']);
    });
});

describe('an unplaced Client role cuts nobody, and never makes everyone a Client', () => {
    it('whatever anyone holds: every room is unreadable, in the whole org', async () => {
        h.db.tables.roles = h.db.tables.roles.filter(r => r.organization_id !== ORG);
        seedLease(h.db, M.onDuty, ORG, { talk: 'radio-unit-10', monitors: ['radio-ops'] });
        seedLease(h.db, M.dispatcher, ORG, { talk: 'radio-dispatch' });
        for (const id of [M.onDuty, M.dispatcher]) {
            const out = await cutOffNets(ORG, id, 'role_permissions');
            expect(out.cut).toEqual([]);
            expect(out.unreadable.length).toBeGreaterThan(0);
        }
        expect(leasesOf(M.onDuty)).toEqual(['radio-ops', 'radio-unit-10']);
        expect(lk.tried).toEqual([]);
    });

    const dockViewer = { id: M.onDuty, organizationId: ORG, roleId: R.member, permissions: STAFF, unit: { id: 10 }, discordId: null };

    it('the nets read the dock makes next says it cannot tell: a Client\'s list would make the dock leave what it omits', async () => {
        const placed = await listVoiceNets(ORG, dockViewer);
        expect(placed.nets.map(n => n.room)).toEqual(expect.arrayContaining(['radio-ops', 'radio-unit-10']));

        // The system Client renamed beside a renamed Member: nothing places it (a renamed Client alone is still placed).
        h.db.tables.roles.find(r => r.id === R.client)!.name = 'Customers';
        h.db.tables.roles.find(r => r.id === R.member)!.name = 'Crew';
        cache.clear();
        await expect(listVoiceNets(ORG, dockViewer)).rejects.toThrow(NETS_UNREADABLE_WORDS);
    });

    it('one failed roles read on a cold cache is the same, and the next read lists them again', async () => {
        cache.clear();
        // getSystemRoles reads twice (the flag, then the fallback) and answers no Client role when both fail.
        h.db.failNext.push({ table: 'roles', verb: 'select' }, { table: 'roles', verb: 'select' });
        await expect(listVoiceNets(ORG, dockViewer)).rejects.toThrow(NETS_UNREADABLE_WORDS);

        const after = await listVoiceNets(ORG, dockViewer);
        expect(after.nets.map(n => n.room)).toEqual(expect.arrayContaining(['radio-ops', 'radio-unit-10']));
    });

    it('a mint in that org still refuses (a Client role that cannot be placed fails closed)', async () => {
        h.db.tables.roles = h.db.tables.roles.filter(r => r.organization_id !== ORG);
        await expect(generateRadioToken(String(M.onDuty), 'radio-ops', ORG)).rejects.toThrow();
    });
});

describe('no row is a refusal, and it cuts', () => {
    it('an operation deleted under its net', async () => {
        seedLease(h.db, M.onDuty, ORG, { talk: OP_ROOM, monitors: ['radio-ops'] });
        h.db.tables.operations = h.db.tables.operations.filter(o => o.id !== OP_LIVE);
        const out = await cutOffNets(ORG, M.onDuty, 'op_access');
        expect(out.cut).toEqual([OP_ROOM]);
        expect(leasesOf(M.onDuty)).toEqual(['radio-ops']);
    });

    it('a request, a unit and a channel deleted under their nets', async () => {
        seedLease(h.db, M.onDuty, ORG, { talk: 'radio-unit-10', monitors: ['radio-req-SR-OPEN01', 'radio-ops'] });
        h.db.tables.service_requests = [];
        h.db.tables.units = h.db.tables.units.filter(u => u.id !== 10);
        h.db.tables.radio_channels = h.db.tables.radio_channels.filter(c => c.id !== 'ops');
        const out = await cutOffNets(ORG, M.onDuty, 'unit_deleted');
        expect(out.cut.sort()).toEqual(['radio-ops', 'radio-req-SR-OPEN01', 'radio-unit-10']);
    });
});

describe("the floor's gains: each takes every net, and a mint is refused too", () => {
    const seat = () => seedLease(h.db, M.onDuty, ORG, { talk: 'radio-ops', monitors: ['radio-unit-10'] });

    it('a removed member', async () => {
        seat();
        userRow(M.onDuty).deleted_at = W.isoIn(-1000);
        expect((await cutOffNets(ORG, M.onDuty, 'removed')).cut.sort()).toEqual(['radio-ops', 'radio-unit-10']);
        expect(leasesOf(M.onDuty)).toEqual([]);
        await expect(generateRadioToken(String(M.onDuty), 'radio-ops', ORG)).rejects.toThrow(/not found|not authorized/);
    });

    it('an active ban, any expiry; a lifted or a run-out ban is no cut', async () => {
        seat();
        const ban = { id: 9, organization_id: ORG, user_id: M.onDuty, discord_id: null, reason: 'x', banned_at: W.isoIn(-1000), lifted_at: null as string | null, expires_at: W.isoIn(3_600_000) as string | null };
        h.db.tables.organization_bans.push(ban);
        ban.expires_at = W.isoIn(-1000);
        expect((await cutOffNets(ORG, M.onDuty, 'banned')).cut).toEqual([]);
        ban.expires_at = W.isoIn(3_600_000);
        ban.lifted_at = W.isoIn(-500);
        expect((await cutOffNets(ORG, M.onDuty, 'banned')).cut).toEqual([]);
        ban.lifted_at = null;
        expect((await cutOffNets(ORG, M.onDuty, 'banned')).cut.sort()).toEqual(['radio-ops', 'radio-unit-10']);
        await expect(generateRadioToken(String(M.onDuty), 'radio-ops', ORG)).rejects.toThrow(/not authorized/);
    });

    it('a ban placed by Discord id alone reaches the member by it', async () => {
        seat();
        h.db.tables.organization_bans.push({ id: 9, organization_id: ORG, user_id: null, discord_id: String(userRow(M.onDuty).discord_id), reason: 'x', banned_at: W.isoIn(-1000), lifted_at: null, expires_at: null });
        expect((await cutOffNets(ORG, M.onDuty, 'banned')).cut.sort()).toEqual(['radio-ops', 'radio-unit-10']);
    });

    it('a platform ban takes every net and the next mint; one that could not be told cuts nobody', async () => {
        seat();
        h.platformDown = true;
        expect((await cutOffNets(ORG, M.onDuty, 'banned')).cut).toEqual([]);
        h.platformDown = false;
        h.platformBans.add(String(userRow(M.onDuty).discord_id));
        expect((await cutOffNets(ORG, M.onDuty, 'banned')).cut.sort()).toEqual(['radio-ops', 'radio-unit-10']);
        await expect(generateRadioToken(String(M.onDuty), 'radio-ops', ORG)).rejects.toThrow(/not authorized/);
    });

    it('made a Client: a responder row left over counts for nothing; their own request stays', async () => {
        h.db.tables.service_requests.find(r => r.id === 'SR-OPEN02')!.client_id = M.onDuty;
        seedLease(h.db, M.onDuty, ORG, { talk: 'radio-req-SR-OPEN01', monitors: ['radio-req-SR-OPEN02', 'radio-ops', 'radio-unit-10'] });
        userRow(M.onDuty).role_id = R.client;
        h.db.grants.set(`${ORG}:${M.onDuty}`, W.CLIENT);
        cache.clear();
        const out = await cutOffNets(ORG, M.onDuty, 'role_change');
        expect(out.cut.sort()).toEqual(['radio-ops', 'radio-req-SR-OPEN01', 'radio-unit-10']);
        expect(leasesOf(M.onDuty)).toEqual(['radio-req-SR-OPEN02']);
        await expect(generateRadioToken(String(M.onDuty), 'radio-req-SR-OPEN01', ORG)).rejects.toThrow(/not authorized/);
    });

    it('their own org suspended, on a standing net; the host suspended, on a guest\'s op net', async () => {
        seat();
        h.db.tables.organizations.find(o => o.id === ORG)!.suspended_at = W.isoIn(-1000);
        cache.clear();
        expect((await cutOffNets(ORG, M.onDuty, 'org_suspended')).cut.sort()).toEqual(['radio-ops', 'radio-unit-10']);

        h.db.tables.operation_allied_orgs = [{ id: 1, operation_id: OP_LIVE, organization_id: OTHER, accepted: true }];
        seedLease(h.db, M.otherMember, OTHER, { talk: OP_ROOM, monitors: ['radio-dispatch'] });
        expect((await cutOffNets(OTHER, M.otherMember, 'org_suspended')).cut).toEqual([OP_ROOM]);
        // Their own nets are their own org's, which is not suspended.
        expect(leasesOf(M.otherMember, OTHER)).toEqual(['radio-dispatch']);
    });

    it('over the member cap (locked) is no cut', async () => {
        seat();
        h.db.tables.pricing_tiers = [{ tier_name: 'free', min_members: 0, max_members: 1, is_active: true }];
        h.db.tables.organizations.find(o => o.id === ORG)!.over_cap_grace_until = W.isoIn(-1000);
        cache.clear();
        expect((await cutOffNets(ORG, M.onDuty, 'role_change')).cut).toEqual([]);
    });
});

describe('the door: lib/db/commsCutSignal.ts, the real one', () => {
    const settle = async (until: () => boolean) => { await vi.waitFor(() => { expect(until()).toBe(true); }); };

    it('signalCutOff runs the cut behind the caller, and returns before it has', async () => {
        seedLease(h.db, M.onDuty, ORG, { talk: 'radio-unit-10' });
        userRow(M.onDuty).unit_id = 20;
        expect(signalCutOff(ORG, M.onDuty, 'unit_move')).toBeUndefined();
        expect(leasesOf(M.onDuty)).toEqual(['radio-unit-10']);
        await settle(() => leasesOf(M.onDuty).length === 0);
    });

    it('four members at a time, each of them cut, duplicates and non-ids dropped', async () => {
        const ids = [M.onDuty, M.offDuty, M.unit20, M.noUnit, M.cleared, M.commsOnly];
        for (const id of ids) {
            seedLease(h.db, id, ORG, { talk: 'radio-unit-30' });
            lk.seat('org-key', 'radio-unit-30', String(id));
        }
        let open!: () => void;
        lk.removeGate = new Promise<void>((resolve) => { open = resolve; });
        signalCutOff(ORG, [...ids, M.onDuty, -1, 1.5, Number.NaN], 'unit_radio_off');
        await settle(() => lk.inFlight === 4);
        expect(lk.inFlight).toBe(4);
        open();
        await settle(() => lk.removed.length === ids.length);
        expect(lk.peakInFlight).toBe(4);
        expect(new Set(lk.removed.map(r => r.identity)).size).toBe(ids.length);
    });

    it('nothing to do is no work at all, and a missing org never reaches a read', async () => {
        const before = h.db.calls.length;
        signalCutOff('', M.onDuty, 'unit_move');
        signalCutOff(null, M.onDuty, 'unit_move');
        signalCutOff(ORG, [], 'unit_move');
        signalRoomCheck(undefined, 'radio-ops', 'net_deleted');
        signalOrgCheck('', 'module_off');
        await new Promise((r) => setTimeout(r, 20));
        expect(h.db.calls.length).toBe(before);
    });

    it('a cut that cannot even load is logged, never a rejection (the change has already saved)', async () => {
        vi.resetModules();
        vi.doMock('../lib/commsCut.js', () => { throw new Error('the cut would not load'); });
        const door = await import('../lib/db/commsCutSignal');
        const rejections: unknown[] = [];
        const onReject = (e: unknown) => { rejections.push(e); };
        process.on('unhandledRejection', onReject);
        expect(() => door.signalCutOff(ORG, M.onDuty, 'unit_move')).not.toThrow();
        await new Promise((r) => setTimeout(r, 30));
        process.off('unhandledRejection', onReject);
        vi.doUnmock('../lib/commsCut.js');
        expect(rejections).toEqual([]);
    });

    it('never throws, and never leaves a rejection, whatever the cut does', async () => {
        seedLease(h.db, M.onDuty, ORG, { talk: 'radio-unit-10' });
        h.db.failNext.push(...Array.from({ length: 10 }, () => ({ table: 'comms_voice_leases', verb: 'select' as Verb })));
        const rejections: unknown[] = [];
        const onReject = (e: unknown) => { rejections.push(e); };
        process.on('unhandledRejection', onReject);
        expect(() => signalCutOff(ORG, M.onDuty, 'unit_move')).not.toThrow();
        expect(() => signalRoomCheck(ORG, 'radio-unit-10', 'unit_radio_off')).not.toThrow();
        expect(() => signalOrgCheck(ORG, 'module_off')).not.toThrow();
        await new Promise((r) => setTimeout(r, 30));
        process.off('unhandledRejection', onReject);
        h.db.failNext.length = 0;
        expect(rejections).toEqual([]);
    });
});

describe('sweep (comms, 2026-11-21): L-b and L-d', () => {
    afterEach(() => { vi.restoreAllMocks(); });

    it('the door never throws on what a raw-id writer hands it: a whole-number string is that member, cut; anything else names nobody', async () => {
        seedLease(h.db, M.onDuty, ORG, { talk: 'radio-unit-10' });
        userRow(M.onDuty).unit_id = 20;
        // A door that passed a client's "111" on matched member 111 in Postgres: the write landed, so the signal must too.
        expect(() => signalCutOff(ORG, String(M.onDuty) as never, 'unit_move')).not.toThrow();
        await vi.waitFor(() => { expect(leasesOf(M.onDuty)).toEqual([]); });
        const before = h.db.calls.length;
        for (const junk of ['abc', '1e3', '-4', '0', {}, undefined, null, [['7']]]) {
            expect(() => signalCutOff(ORG, junk as never, 'unit_move')).not.toThrow();
        }
        await new Promise((r) => setTimeout(r, 20));
        expect(h.db.calls.length).toBe(before);
    });

    it('the op gate writes an operation id into its audit fields only when it is one', async () => {
        const denial = async (id: string): Promise<InstanceType<typeof SecurityDenial>> => {
            try {
                await generateOpRadioToken(String(M.onDuty), id, ORG);
            } catch (e) {
                if (e instanceof SecurityDenial) return e;
                throw e;
            }
            throw new Error('minted');
        };
        const junk = await denial(`<b>${'x'.repeat(4000)}</b>`);
        expect(junk.auditFields).toMatchObject({ operationId: null, reason: 'operation_not_found' });
        const upper = 'ABCDEF01-0000-4000-8000-000000000001';
        expect((await denial(upper)).auditFields).toMatchObject({ operationId: upper.toLowerCase(), reason: 'operation_not_found' });
    });

    it('a role edit that cuts 250 members in a minute spends the cut\'s own budget, never the one every denial needs', async () => {
        // A fresh window: this file's other rows were written minutes "earlier".
        const base = Date.now() + 10 * 60_000;
        vi.spyOn(Date, 'now').mockReturnValue(base);
        h.db.calls.length = 0;
        for (let i = 0; i < 250; i++) {
            await persistSecurityEvent({ event: 'comms.cut.removed', outcome: 'removed', organizationId: ORG, actorUserId: 10_000 + i, targetUserId: 10_000 + i, room: 'radio-unit-10', reason: 'role_permissions' });
        }
        await persistSecurityEvent({ event: 'authz.cross_org.denied', outcome: 'denied', organizationId: ORG, actorUserId: 5 });
        const events = h.db.calls.filter(c => c.table === 'security_events' && c.verb === 'insert').map(c => String(c.rows?.[0]?.event));
        expect(events.filter(e => e === 'comms.cut.removed')).toHaveLength(200);
        expect(events).toContain('authz.cross_org.denied');
    });
});

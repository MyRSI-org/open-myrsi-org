// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeFleetDb } from './fixtures/fleetDb';

// =============================================================================
// Readiness test 4, crew (lib/fleet/readiness.ts assessCrew; lib/db/fleetReadiness.ts readReadiness's `op`)
// =============================================================================
// For a window tied to an operation, each hull on it is assessed from the operation's seats as Operations' own detail
// read projects them for THIS viewer (getOperationSeatsForReader stands in here with the real projection over a fixture;
// tests/fleetReadinessCrewAllied.test.ts runs the real read):
//   - names (a seat holder, an allied guest's label) reach fleet:manage holders who read operations, and nobody else;
//   - a certificate held but stale counts unmet, never a holding.
//   - an ally's member is their guest label, "Not assessed: allied crew", and no certificate of theirs is read;
//   - a hull's held booking for the chosen operation is not a clash (Free leaves it out), only while the viewer reads it;
//   - a withheld operation (a draft, a PIN operation, over the viewer's clearance) or one not in this org: not assessed,
//     with its reason, naming no seat holder; the Academy off: not assessed;
//   - An operation, its seats or a module switch that could not be read is unavailable, never a pass or "short".
// A failed test 4 counts against "clear"; not assessed or unavailable counts neither way.
// =============================================================================

const h = vi.hoisted(() => ({
    db: null as unknown as FakeFleetDb,
    ops: new Map<string, Record<string, unknown>>(),
    opReads: [] as Array<{ id: string; org: string; viewer: number | null }>,
    headReads: [] as Array<{ id: string; org: string; viewer: number }>,
    opFails: false,
}));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeFleetDb } = await import('./fixtures/fleetDb');
    h.db = makeFleetDb({ columns: { certifications: ['id', 'organization_id', 'name', 'refresh_months', 'refresh_set_at'], user_certifications: ['user_id', 'certification_id', 'awarded_at', 'reviewed_at'] } });
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
// Operations' seats read: the fixture through the REAL projection when a viewer is given (unprojected without one, as
// the server-internal call is), scoped to the host org it is asked for.
// readsOperationInFull is the same verdict from the head alone (no seat), asked when the Academy is off or unread.
vi.mock('../lib/db/ops.js', async () => {
    const { projectOperationForViewer, isOperationStaff, isOperationStub } = await import('../lib/operations/projection');
    const project = (id: string, org: string, user: { id: number }) => {
        const op = h.ops.get(id) as never as { organizationId: string; participants: Array<{ userId: number }> } | undefined;
        if (!op || op.organizationId !== org) return null;
        const flags = { staff: isOperationStaff(op as never, user as never), deputy: false, onRoster: op.participants.some((p) => p.userId === user.id), allyOfficer: false };
        return projectOperationForViewer(op as never, user as never, flags);
    };
    return {
        OP_CHILD_LIMIT: 1000,
        getOperationSeatsForReader: async (id: string, org: string, user?: { id: number } | null) => {
            h.opReads.push({ id, org, viewer: user?.id ?? null });
            if (h.opFails) throw new Error('the operation read failed');
            if (!user) return h.ops.get(id)?.organizationId === org ? h.ops.get(id) : null;
            return project(id, org, user);
        },
        readsOperationInFull: async (id: string, org: string, user: { id: number }) => {
            h.headReads.push({ id, org, viewer: user.id });
            if (h.opFails) throw new Error('the operation read failed');
            const v = project(id, org, user);
            return !!v && !isOperationStub(v as never);
        },
    };
});

const W = await import('./fixtures/fleetWorld');
const { ORG, OTHER, M, HULL, A, HOUR, isoIn } = W;
const { cache } = await import('../lib/cache');
const readiness = await import('../lib/db/fleetReadiness');
const { assessCrew, assessHull, crewNotAssessed, isOperationIdParam } = await import('../lib/fleet/readiness');

const OP = '77777777-7777-4777-8777-777777777777';
const DRAFT = '88888888-8888-4888-8888-888888888888';
const PIN = '99999999-9999-4999-8999-999999999999';
const SECRET = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const NOT_OURS = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const GUEST_KEY = -4242;

/** A fleet officer who reads operations but runs none (not staff of an operation they do not own). */
const lead = { ...A.officer, id: 99, permissions: ['fleet:view', 'fleet:manage_own', 'fleet:manage', 'operations:view'] };
/** fleet:view and operations:view, no fleet:manage: never names anybody. */
const member = A.peer;

const slot = (id: number, label: string, extra: Record<string, unknown> = {}) => ({
    id, operationId: OP, label, capacity: 1, sortOrder: id, assignments: [], createdAt: isoIn(-HOUR), ...extra,
});
const seat = (id: number, parent: number, label: string, role: string, holders: number[], roleIds: Record<number, number> = {}) => slot(id, label, {
    parentSlotId: parent, seatRole: role,
    assignments: holders.map((u, i) => ({ id: id * 10 + i, operationId: OP, slotId: id, userId: u, status: 'assigned', createdAt: isoIn(-HOUR), applicant: { id: u, name: `M${u}`, roleId: roleIds[u] ?? 2 } })),
});

/** RUSTED CROWN: ALBATROSS (four named seats: the owner, an ally's guest, an open Medic, a Client); MERCY (a seat of its own for two, one held). */
function opFixture(id: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        id, organizationId: ORG, name: 'RUSTED CROWN', status: 'Scheduled', type: 'Rescue', ownerId: M.admin, isSpecial: false, clearanceLevel: 0,
        limitingMarkers: [], scheduledStart: isoIn(HOUR), scheduledEnd: isoIn(4 * HOUR),
        participants: [
            { userId: M.owner, user: { id: M.owner, name: 'Mira Sovik', roleId: 2 } },
            { userId: GUEST_KEY, user: { id: GUEST_KEY, name: 'Raven · KSTRL' }, guest: { handle: 'Raven', orgCode: 'KSTRL', certifications: [{ id: 5, name: 'Medical II' }] } },
            { userId: M.client, user: { id: M.client, name: 'Cal Client', roleId: 1 } },
            { userId: M.peer, user: { id: M.peer, name: 'Tom Halloran', roleId: 2 } },
        ],
        shipSlots: [
            slot(1001, 'ALBATROSS', { hull: { userShipId: HULL.albatross, name: 'ALBATROSS', model: 'Carrack', ownerId: M.owner, held: true } }),
            seat(1002, 1001, 'Seat 1', 'Pilot', [M.owner]),
            seat(1003, 1001, 'Seat 2', 'Turret', [GUEST_KEY]),
            seat(1004, 1001, 'Seat 3', 'Medic', []),
            seat(1005, 1001, 'Seat 4', 'Gunner', [M.client], { [M.client]: 1 }),
            { ...seat(1010, 0, 'MERCY', '', [M.peer]), parentSlotId: undefined, seatRole: undefined, capacity: 2, hull: { userShipId: HULL.mercy, name: 'MERCY', model: 'Cutlass Red', ownerId: M.owner, held: true } },
            // A hull withdrawn from the operation is not on it.
            slot(1020, 'WORKHORSE', { hull: { userShipId: HULL.workhorse, name: 'WORKHORSE', model: 'Aurora MR', ownerId: M.peer, held: false } }),
        ],
        ...extra,
    };
}

const window = () => ({ startMs: Date.now() + HOUR, endMs: Date.now() + 4 * HOUR });
/** A held booking over the window. */
const held = (id: string, hull: number, op: string) => ({ id, organization_id: ORG, user_ship_id: hull, holder_kind: 'operation', holder_id: op, state: 'held', starts_at: isoIn(HOUR), ends_at: isoIn(4 * HOUR), requested_until: null, created_by: M.officer });
const ANOTHER_OP = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const read = (viewer: typeof A.officer, op: string | null) => readiness.readReadiness(ORG, viewer, window(), Date.now(), op);
const rowsOf = async (viewer: typeof A.officer, op: string | null) => {
    const r = await read(viewer, op);
    if (r.rows.status !== 'ok') throw new Error('readiness unavailable');
    return new Map(r.rows.rows.map((x) => [x.hull.id, x]));
};
const academyOn = (on: boolean) => {
    for (const o of h.db.tables.organizations) if (o.id === ORG) o.features = on ? { academy: { enabled: true } } : {};
    cache.clear();
};

beforeEach(() => {
    W.seedWorld(h.db);
    academyOn(true);
    h.ops = new Map([
        [OP, opFixture(OP)],
        [DRAFT, opFixture(DRAFT, { status: 'Planning' })],
        [PIN, opFixture(PIN, { isSpecial: true })],
        [SECRET, opFixture(SECRET, { clearanceLevel: 5 })],
        [NOT_OURS, opFixture(NOT_OURS, { organizationId: OTHER })],
    ]);
    h.opReads = [];
    h.headReads = [];
    h.opFails = false;
    // The bookings the elements hold (ALBATROSS, MERCY: what an element's `hull.held` is read from), and APOLLO, held for
    // the operation with no seat planned on it.
    h.db.tables.fleet_bookings = [held('bk-albatross', HULL.albatross, OP), held('bk-mercy', HULL.mercy, OP), held('bk-apollo', HULL.apollo, OP)];
});

// ── The rules, pure ─────────────────────────────────────────────────────────────────────────────────────────

describe('assessCrew: open seats by seat, a member short of a certificate by name, a stale one a gap', () => {
    const wants = [{ id: 5, name: 'Medical II' }];
    const medic = (holders: Parameters<typeof assessCrew>[0][number]['holders']) => [{ slotId: 1, label: 'Seat 3 · Medic', capacity: 1, wants, holders }];
    const holdings = (held: number[], stale: number[]) => ({ held: new Map([[7, new Set(held)]]), stale: new Map([[7, new Set(stale)]]) });

    it('a certificate held but past its refresh counts unmet, named with stale; held and current is met; not held is a gap', () => {
        expect(assessCrew(medic([{ kind: 'member', userId: 7 }]), holdings([5], [5]))).toMatchObject({
            state: 'assessed', met: false, lacking: [{ slotId: 1, label: 'Seat 3 · Medic', userId: 7, certificates: [{ id: 5, name: 'Medical II', stale: true }] }],
        });
        expect(assessCrew(medic([{ kind: 'member', userId: 7 }]), holdings([5], []))).toMatchObject({ state: 'assessed', met: true, lacking: [] });
        expect(assessCrew(medic([{ kind: 'member', userId: 7 }]), holdings([], []))).toMatchObject({
            met: false, lacking: [{ userId: 7, certificates: [{ id: 5, stale: false }] }],
        });
    });

    it('a member on a seat that asks for a certificate, with no holdings read, is unavailable, never met', () => {
        expect(assessCrew(medic([{ kind: 'member', userId: 7 }]), null)).toEqual({ state: 'unavailable' });
    });

    it('an ally\'s member is their label and never assessed: no holdings are needed, none consulted', () => {
        const v = assessCrew(medic([{ kind: 'guest', handle: 'Raven', orgCode: 'KSTRL' }]), null);
        expect(v).toMatchObject({ state: 'assessed', met: true, lacking: [], allied: [{ slotId: 1, label: 'Seat 3 · Medic', handle: 'Raven', orgCode: 'KSTRL' }] });
    });

    it('a seat held unnamed (a Client, by role id) counts as held and is never named or assessed', () => {
        expect(assessCrew(medic([{ kind: 'unnamed' }]), null)).toEqual({ state: 'assessed', met: true, seatless: false, open: [], lacking: [], allied: [] });
    });

    it('open places are named by seat; a hull on the operation with no seat is not met; never a figure of merit', () => {
        const v = assessCrew([{ slotId: 2, label: 'MERCY', capacity: 2, wants: [], holders: [{ kind: 'member', userId: 8 }] }], null);
        expect(v).toMatchObject({ state: 'assessed', met: false, open: [{ slotId: 2, label: 'MERCY', open: 1 }] });
        expect(assessCrew([], null)).toMatchObject({ state: 'assessed', met: false, seatless: true });
        expect(JSON.stringify(v)).not.toMatch(/%|percent|score/i);
    });

    it('a short crew fails the hull (Crew short); not assessed or unavailable counts neither way', () => {
        const now = Date.now();
        const base = { claimLevel: 'visible' as const, orgOwned: false, condition: 'flyable' as const, coverUntil: null, coverLti: true, lentOut: false, inStorage: false, held: [] };
        const short = assessHull({ ...base, crew: assessCrew([], null) }, window(), now);
        expect(short).toMatchObject({ clear: false, failures: ['crew_short'] });
        for (const crew of [crewNotAssessed('no_operation'), { state: 'unavailable' as const }]) {
            expect(assessHull({ ...base, crew }, window(), now)).toMatchObject({ clear: true, failures: [], crew });
        }
        expect(assessHull(base, window(), now)?.crew).toEqual({ state: 'not_assessed', reason: 'no_operation' });
    });
});

// ── The read ────────────────────────────────────────────────────────────────────────────────────────────────

describe('readReadiness with an operation: names only to fleet:manage, through Operations\' projection', () => {
    it('a fleet officer: each hull on the operation assessed from its seats; the rest not on it', async () => {
        const rows = await rowsOf(A.officer, OP);
        expect(rows.get(HULL.albatross)?.crew).toEqual({
            state: 'assessed', met: false, seatless: false,
            open: [{ slotId: 1004, label: 'Seat 3 · Medic', open: 1 }],
            lacking: [],
            allied: [{ slotId: 1003, label: 'Seat 2 · Turret', handle: 'Raven', orgCode: 'KSTRL' }],
        });
        expect(rows.get(HULL.albatross)?.failures).toContain('crew_short');
        expect(rows.get(HULL.albatross)?.clear).toBe(false);
        expect(rows.get(HULL.mercy)?.crew).toMatchObject({ state: 'assessed', open: [{ slotId: 1010, label: 'MERCY', open: 1 }] });
        expect(rows.get(HULL.apollo)?.crew).toMatchObject({ state: 'assessed', met: false, seatless: true });
        // Withdrawn from the operation (its booking no longer held): not on it.
        expect(rows.get(HULL.workhorse)?.crew).toEqual({ state: 'not_assessed', reason: 'not_on_operation' });
        // Read in this org, for this viewer: the projection was asked for them.
        expect(h.opReads).toEqual([{ id: OP, org: ORG, viewer: A.officer.id }]);
    });

    it('a Client holding a seat is never named; the seat counts as held', async () => {
        const r = await read(A.officer, OP);
        const crew = JSON.stringify(r.rows.status === 'ok' ? r.rows.rows.map((x) => x.crew) : null);
        expect(crew).not.toContain(String(M.client));
        expect(crew).not.toContain('Cal Client');
        expect(crew).not.toContain('Seat 4');
    });

    it('without fleet:manage nothing is named and the operation is never read', async () => {
        const rows = await rowsOf(member, OP);
        for (const row of rows.values()) expect(row.crew).toEqual({ state: 'not_assessed', reason: 'op_withheld' });
        expect(JSON.stringify([...rows.values()])).not.toMatch(/Raven|KSTRL|Seat \d/);
        expect(h.opReads).toEqual([]);
    });

    it('fleet:manage without a reader of operations is withheld too (operation:get_details\'s gate)', async () => {
        const rows = await rowsOf({ ...lead, permissions: ['fleet:view', 'fleet:manage_own', 'fleet:manage'] }, OP);
        for (const row of rows.values()) expect(row.crew).toEqual({ state: 'not_assessed', reason: 'op_withheld' });
        expect(h.opReads).toEqual([]);
        // A booking's holder stays unsaid to a viewer who does not read the operation: Free keeps it (no oracle by op=).
        for (const id of [HULL.albatross, HULL.mercy, HULL.apollo]) expect(rows.get(id)?.failures, String(id)).toContain('booked');
    });

    it('a hull\'s own held booking for the chosen operation is not a clash: it reads by its other tests and its crew, and may be clear', async () => {
        const rows = await rowsOf(A.officer, OP);
        for (const id of [HULL.albatross, HULL.mercy, HULL.apollo]) {
            expect(rows.get(id)?.failures, String(id)).toEqual(['crew_short']);
            expect(rows.get(id)?.clash, String(id)).toBeNull();
        }
        // MERCY's seat for two, both held: crew met, and the hull is clear for the operation.
        const fx = opFixture(OP);
        const slots = fx.shipSlots as Array<Record<string, unknown>>;
        const mercy = slots.findIndex((s) => s.id === 1010);
        slots[mercy] = { ...seat(1010, 0, 'MERCY', '', [M.peer, M.owner]), parentSlotId: undefined, seatRole: undefined, capacity: 2, hull: slots[mercy].hull };
        h.ops.set(OP, fx);
        const full = await rowsOf(A.officer, OP);
        expect(full.get(HULL.mercy)).toMatchObject({ failures: [], clear: true, crew: { state: 'assessed', met: true } });
    });

    it('a held booking for another operation over the window does not put a hull on this one, and still reads Booked', async () => {
        h.db.tables.fleet_bookings.push(held('bk-workhorse', HULL.workhorse, ANOTHER_OP), held('bk-albatross-2', HULL.albatross, ANOTHER_OP));
        const rows = await rowsOf(A.officer, OP);
        expect(rows.get(HULL.workhorse)?.crew).toEqual({ state: 'not_assessed', reason: 'not_on_operation' });
        expect(rows.get(HULL.workhorse)?.failures).toContain('booked');
        // ALBATROSS is on this operation AND held for another over the window: that one is a clash.
        expect(rows.get(HULL.albatross)?.failures).toEqual(['booked', 'crew_short']);
    });

    it('Operations switched off: not assessed because Operations is off (never "withheld"), and the operation is not read', async () => {
        for (const o of h.db.tables.organizations) if (o.id === ORG) o.features = { academy: { enabled: true }, operations: { enabled: false } };
        cache.clear();
        const rows = await rowsOf(A.officer, OP);
        for (const row of rows.values()) expect(row.crew).toEqual({ state: 'not_assessed', reason: 'operations_off' });
        expect(h.opReads).toEqual([]);
        expect(h.headReads).toEqual([]);
        // The Academy's switch unread changes nothing: with Operations off no seat is read anyway.
        for (const o of h.db.tables.organizations) if (o.id === ORG) o.features = { operations: { enabled: false } };
        cache.clear();
        const again = await rowsOf(A.officer, OP);
        for (const row of again.values()) expect(row.crew).toEqual({ state: 'not_assessed', reason: 'operations_off' });
    });

    it('an operation id sent in upper case is the same operation: the same rows and verdicts, its own bookings no clash', async () => {
        const LETTERS = 'deadbeef-0000-4000-8000-00000000abcd';
        h.ops.set(LETTERS, opFixture(LETTERS));
        h.db.tables.fleet_bookings = [held('bk-albatross', HULL.albatross, LETTERS), held('bk-mercy', HULL.mercy, LETTERS), held('bk-apollo', HULL.apollo, LETTERS)];
        const lower = await rowsOf(A.officer, LETTERS);
        const upper = await rowsOf(A.officer, LETTERS.toUpperCase());
        expect([...upper.entries()].map(([id, r]) => [id, r.failures, r.crew, r.clash])).toEqual([...lower.entries()].map(([id, r]) => [id, r.failures, r.crew, r.clash]));
        expect(upper.get(HULL.mercy)?.failures).not.toContain('booked');
    });

    it('a lent hull brought to the operation on its loan\'s own hold is neither Booked nor Lent for it; for another operation it is both', async () => {
        // MERCY is out on loan; its element rides the loan's hold, not an operation booking.
        for (const s of h.db.tables.user_ships) if (s.id === HULL.mercy) s.lent_out = true;
        h.db.tables.fleet_bookings = h.db.tables.fleet_bookings.filter((b) => b.id !== 'bk-mercy');
        h.db.tables.fleet_bookings.push({ ...held('bk-mercy-loan', HULL.mercy, OP), holder_kind: 'loan', holder_id: 'loan-1' });
        h.db.tables.operation_ship_slots = [{ id: 1010, operation_id: OP, parent_slot_id: null, ship_id: null, fleet_booking_id: 'bk-mercy-loan', updated_at: isoIn(-HOUR) }];
        const rows = await rowsOf(A.officer, OP);
        expect(rows.get(HULL.mercy)?.failures).toEqual(['crew_short']);
        expect(rows.get(HULL.mercy)?.clash).toBeNull();
        const other = await rowsOf(A.officer, ANOTHER_OP);
        expect(other.get(HULL.mercy)?.failures).toEqual(expect.arrayContaining(['booked', 'lent']));
        // An element of ANOTHER operation riding the hold does not make it this operation's.
        h.db.tables.operation_ship_slots = [{ id: 1010, operation_id: ANOTHER_OP, parent_slot_id: null, ship_id: null, fleet_booking_id: 'bk-mercy-loan', updated_at: isoIn(-HOUR) }];
        const notOurs = await rowsOf(A.officer, OP);
        expect(notOurs.get(HULL.mercy)?.failures).toEqual(expect.arrayContaining(['booked', 'lent']));
    });

    it('allied crew by guest label: the roster\'s certificates are not taken as a holding (the real read: fleetReadinessCrewAllied)', async () => {
        h.db.calls.length = 0;
        const rows = await rowsOf(A.officer, OP);
        const allied = rows.get(HULL.albatross)?.crew;
        expect(allied?.state === 'assessed' && allied.allied).toEqual([{ slotId: 1003, label: 'Seat 2 · Turret', handle: 'Raven', orgCode: 'KSTRL' }]);
        // The guest's certificates on the roster are the host's own pick, and test 4 does not take them as a holding.
        expect(allied?.state === 'assessed' && allied.lacking).toEqual([]);
        const touched = h.db.calls.filter((c) => /certif|academy|enrol/.test(c.table) || JSON.stringify(c.filters).includes(OTHER) || JSON.stringify(c.filters).includes(String(GUEST_KEY)));
        expect(touched).toEqual([]);
    });

    it('a draft, a PIN operation, one over the viewer\'s clearance, one of another org: not assessed, withheld, no seat holder named', async () => {
        for (const op of [DRAFT, PIN, SECRET, NOT_OURS]) {
            // A hull held for the withheld operation itself: no oracle by op=, so its booking stays Booked, its holder unsaid.
            h.db.tables.fleet_bookings = [held('bk-albatross', HULL.albatross, OP), held('bk-mercy', HULL.mercy, OP), held('bk-apollo', HULL.apollo, OP), held(`bk-own-${op}`, HULL.workhorse, op)];
            for (const academy of [true, false]) {
                academyOn(academy);
                const rows = await rowsOf(lead, op);
                // With the Academy off the seats read is still asked, and it withholds the operation exactly as with it on.
                for (const row of rows.values()) expect(row.crew, op).toEqual({ state: 'not_assessed', reason: 'op_withheld' });
                // The hull's own owner is the fleet record's (named there already); the crew names nobody.
                expect(JSON.stringify([...rows.values()].map((r) => r.crew)), op).not.toMatch(/Raven|KSTRL|Seat \d|userId/);
                expect(rows.get(HULL.workhorse)?.failures, `${op} academy ${academy}`).toEqual(['booked']);
                expect(rows.get(HULL.workhorse)?.clash?.operation, `${op} academy ${academy}`).toEqual({ visible: false });
            }
        }
        academyOn(true);
        // Its staff read their own draft in full, as Operations gives it them.
        const own = await rowsOf(A.officer, DRAFT);
        expect(own.get(HULL.albatross)?.crew.state).toBe('assessed');
    });

    it('The Academy off: open seats still counted, certificates not checked; the operation\'s own bookings still left out of Free', async () => {
        academyOn(false);
        const rows = await rowsOf(A.officer, OP);
        expect(rows.get(HULL.albatross)?.crew).toEqual({
            state: 'assessed', met: false, seatless: false,
            open: [{ slotId: 1004, label: 'Seat 3 · Medic', open: 1 }],
            lacking: [],
            allied: [{ slotId: 1003, label: 'Seat 2 · Turret', handle: 'Raven', orgCode: 'KSTRL' }],
            certificatesUnchecked: true,
        });
        expect(rows.get(HULL.albatross)?.failures).toEqual(['crew_short']);
        expect(rows.get(HULL.apollo)?.crew).toMatchObject({ state: 'assessed', seatless: true, certificatesUnchecked: true });
        expect(rows.get(HULL.workhorse)?.crew).toEqual({ state: 'not_assessed', reason: 'not_on_operation' });
        expect(h.opReads).toEqual([{ id: OP, org: ORG, viewer: A.officer.id }]);
        expect(h.headReads).toEqual([]);
        // Free does not change with the Academy's switch: the hulls held for the chosen operation are not Booked for it.
        for (const id of [HULL.albatross, HULL.mercy, HULL.apollo]) {
            expect(rows.get(id)?.failures, String(id)).not.toContain('booked');
            expect(rows.get(id)?.clash, String(id)).toBeNull();
        }
        // A draft read from its roster: the same.
        const fx = opFixture(DRAFT, { status: 'Planning' });
        (fx.participants as Array<Record<string, unknown>>).push({ userId: lead.id, user: { id: lead.id, name: 'Lee Lead', roleId: 2 } });
        h.ops.set(DRAFT, fx);
        h.db.tables.fleet_bookings = [held('bk-draft', HULL.albatross, DRAFT)];
        const draft = await rowsOf(lead, DRAFT);
        expect(draft.get(HULL.albatross)?.failures).not.toContain('booked');
        expect(draft.get(HULL.albatross)?.clash).toBeNull();
        // The seats read failing: the crew could not be read; the booking stays Booked, its holder unsaid.
        h.opFails = true;
        const failed = await rowsOf(lead, DRAFT);
        expect(failed.get(HULL.albatross)?.crew).toEqual({ state: 'unavailable' });
        expect(failed.get(HULL.albatross)?.failures).toEqual(['booked']);
        expect(failed.get(HULL.albatross)?.clash?.operation).toEqual({ visible: false });
    });

    it('no operation: not assessed, no operation chosen, and nothing of Operations is read', async () => {
        const rows = await rowsOf(A.officer, null);
        for (const row of rows.values()) expect(row.crew).toEqual({ state: 'not_assessed', reason: 'no_operation' });
        expect(h.opReads).toEqual([]);
    });

    it('The operation read failing, its seats unread, an element\'s hull unread or the switches unread is unavailable, never met or short', async () => {
        const unavailableEverywhere = async () => {
            const rows = await rowsOf(A.officer, OP);
            for (const row of rows.values()) {
                expect(row.crew).toEqual({ state: 'unavailable' });
                expect(row.failures).not.toContain('crew_short');
            }
        };
        h.opFails = true;
        await unavailableEverywhere();
        h.opFails = false;
        h.ops.set(OP, opFixture(OP, { seatsUnavailable: true }));
        await unavailableEverywhere();
        // The seats unread, the operation read in full: its own bookings are still no clash.
        expect((await rowsOf(A.officer, OP)).get(HULL.albatross)?.failures).toEqual([]);
        // One element whose hull could not be read: the hulls it may be are unknown, not "not on this operation".
        const fx = opFixture(OP);
        (fx.shipSlots as Array<Record<string, unknown>>).push(slot(1030, 'UNREAD', { hull: null }));
        h.ops.set(OP, fx);
        const rows = await rowsOf(A.officer, OP);
        expect(rows.get(HULL.albatross)?.crew.state).toBe('assessed');
        expect(rows.get(HULL.workhorse)?.crew).toEqual({ state: 'unavailable' });
        expect(rows.get(HULL.apollo)?.crew).toEqual({ state: 'unavailable' });
        h.ops.set(OP, opFixture(OP));
        cache.clear();
        h.db.tables.organizations = h.db.tables.organizations.filter((o) => o.id !== ORG);
        await unavailableEverywhere();
    });

    it('a list the detail read may have cut (its child cap) is unavailable, never a seat called open', async () => {
        const fx = opFixture(OP);
        const many = Array.from({ length: 1000 }, (_, i) => slot(5000 + i, `S${i}`));
        fx.shipSlots = [...(fx.shipSlots as unknown[]), ...many];
        h.ops.set(OP, fx);
        const rows = await rowsOf(A.officer, OP);
        for (const row of rows.values()) expect(row.crew).toEqual({ state: 'unavailable' });
        expect(rows.get(HULL.albatross)?.failures).toEqual([]);
    });

    it('the handler refuses an operation id that is not one', () => {
        expect(isOperationIdParam(OP)).toBe(true);
        for (const bad of ['', 'x', `${OP}'`, 42, null, `${OP},${OP}`]) expect(isOperationIdParam(bad)).toBe(false);
    });
});

// ── The seat names a certificate, and the check reads who holds it ─────────────────────────────────────
describe('readReadiness: real holdings name the short seat', () => {
    const MEDICAL = { id: 5, name: 'Medical II' };
    const ALBATROSS_PILOT = 1002;
    const asksFor = (slotId: number, cert = MEDICAL) => {
        const fx = h.ops.get(OP) as { shipSlots: Array<Record<string, unknown>> };
        const s = fx.shipSlots.find((x) => x.id === slotId) as Record<string, unknown>;
        s.requiredCertification = cert;
    };
    const certRow = (extra: Record<string, unknown> = {}) => ({ id: 5, organization_id: ORG, name: 'Medical II', refresh_months: null, refresh_set_at: null, ...extra });
    const holding = (user: number, extra: Record<string, unknown> = {}) => ({ user_id: user, certification_id: 5, awarded_at: isoIn(-HOUR * 24), reviewed_at: null, ...extra });
    const heldReads = () => h.db.calls.filter((c: { table: string; verb: string }) => c.table === 'user_certifications' && c.verb === 'select');

    beforeEach(() => {
        h.db.tables.certifications = [certRow()];
        h.db.tables.user_certifications = [];
    });

    it('a seated member without it: the seat and the member named, crew short, and the certificate said', async () => {
        asksFor(ALBATROSS_PILOT);
        const rows = await rowsOf(A.officer, OP);
        const crew = rows.get(HULL.albatross)?.crew;
        expect(crew).toMatchObject({ state: 'assessed', met: false, lacking: [{ slotId: ALBATROSS_PILOT, label: 'Seat 1 · Pilot', userId: M.owner, certificates: [{ id: 5, name: 'Medical II', stale: false }] }] });
        expect(rows.get(HULL.albatross)?.failures).toContain('crew_short');
    });

    it('holding it, the seat is not short', async () => {
        asksFor(ALBATROSS_PILOT);
        h.db.tables.user_certifications = [holding(M.owner)];
        const crew = (await rowsOf(A.officer, OP)).get(HULL.albatross)?.crew;
        expect(crew).toMatchObject({ state: 'assessed', lacking: [] });
    });

    it("Held past its refresh is a gap that says so, never a holding", async () => {
        asksFor(ALBATROSS_PILOT);
        h.db.tables.certifications = [certRow({ refresh_months: 6, refresh_set_at: isoIn(-HOUR * 24 * 400) })];
        h.db.tables.user_certifications = [holding(M.owner, { awarded_at: isoIn(-HOUR * 24 * 300) })];
        const crew = (await rowsOf(A.officer, OP)).get(HULL.albatross)?.crew;
        expect(crew).toMatchObject({ lacking: [{ slotId: ALBATROSS_PILOT, userId: M.owner, certificates: [{ id: 5, stale: true }] }] });
    });

    // The certificate is judged at the operation's window, not at now.
    it('a holding whose refresh lapses a day before an operation three days out needs review for it; a window today reads met', async () => {
        asksFor(ALBATROSS_PILOT);
        const now = Date.now();
        const DAY = 24 * HOUR;
        // Six months' refresh, falling due two days from now.
        const awarded = new Date(now);
        awarded.setUTCMonth(awarded.getUTCMonth() - 6);
        h.db.tables.certifications = [certRow({ refresh_months: 6, refresh_set_at: new Date(now - 400 * DAY).toISOString() })];
        h.db.tables.user_certifications = [holding(M.owner, { awarded_at: new Date(awarded.getTime() + 2 * DAY).toISOString() })];
        const crewAt = async (startMs: number) => {
            const r = await readiness.readReadiness(ORG, A.officer, { startMs, endMs: startMs + 3 * HOUR }, now, OP);
            if (r.rows.status !== 'ok') throw new Error('readiness unavailable');
            return r.rows.rows.find((x) => x.hull.id === HULL.albatross)?.crew;
        };
        expect(await crewAt(now + 3 * DAY)).toMatchObject({ state: 'assessed', met: false, lacking: [{ slotId: ALBATROSS_PILOT, userId: M.owner, certificates: [{ id: 5, stale: true }] }] });
        expect(await crewAt(now + HOUR)).toMatchObject({ state: 'assessed', lacking: [] });
    });

    it("a seat of its own (an element with no named seats) reads the element's certificate", async () => {
        asksFor(1010);
        const crew = (await rowsOf(A.officer, OP)).get(HULL.mercy)?.crew;
        expect(crew).toMatchObject({ lacking: [{ slotId: 1010, label: 'MERCY', userId: M.peer, certificates: [{ id: 5, name: 'Medical II' }] }] });
    });

    it('asks only about the seated members on a seat that wants one, and only those certificates', async () => {
        asksFor(ALBATROSS_PILOT);
        await rowsOf(A.officer, OP);
        const filters = heldReads().flatMap((c: { filters: unknown[] }) => c.filters).map((f: unknown) => JSON.stringify(f));
        expect(filters.some((f: string) => f.includes(String(M.owner)))).toBe(true);
        expect(filters.some((f: string) => f.includes(String(M.peer)))).toBe(false);
    });

    it("an ally's member on such a seat is never assessed and nothing of theirs is read", async () => {
        asksFor(1003);
        const crew = (await rowsOf(A.officer, OP)).get(HULL.albatross)?.crew;
        expect(crew).toMatchObject({ state: 'assessed', lacking: [], allied: [{ slotId: 1003, label: 'Seat 2 · Turret', handle: 'Raven', orgCode: 'KSTRL' }] });
        expect(heldReads()).toEqual([]);
    });

    it('a Client on such a seat holds it unnamed, and is not asked about', async () => {
        asksFor(1005);
        const crew = (await rowsOf(A.officer, OP)).get(HULL.albatross)?.crew;
        expect(JSON.stringify(crew)).not.toContain(String(M.client));
        expect(heldReads()).toEqual([]);
    });

    it('a holdings read that fails is Unavailable for that hull, never met and never short', async () => {
        asksFor(ALBATROSS_PILOT);
        h.db.failNext.push({ table: 'user_certifications', verb: 'select' });
        const rows = await rowsOf(A.officer, OP);
        expect(rows.get(HULL.albatross)?.crew).toEqual({ state: 'unavailable' });
        expect(rows.get(HULL.albatross)?.failures).not.toContain('crew_short');
        // Only the hull with someone on such a seat: another on the operation is still assessed.
        expect(rows.get(HULL.mercy)?.crew).toMatchObject({ state: 'assessed', open: [{ slotId: 1010, label: 'MERCY', open: 1 }] });
    });

    it('The Academy off: a seat that asks for a certificate is only counted, no holding is read and none is called lacking', async () => {
        asksFor(ALBATROSS_PILOT);
        academyOn(false);
        const rows = await rowsOf(A.officer, OP);
        expect(rows.get(HULL.albatross)?.crew).toMatchObject({ state: 'assessed', lacking: [], certificatesUnchecked: true });
        expect(heldReads()).toEqual([]);
        // With it on, the same seat is asked about (the holdings read is made).
        academyOn(true);
        await rowsOf(A.officer, OP);
        expect(heldReads().length).toBeGreaterThan(0);
    });

    it('no seat asks: no holding is read', async () => {
        await rowsOf(A.officer, OP);
        expect(heldReads()).toEqual([]);
    });
});

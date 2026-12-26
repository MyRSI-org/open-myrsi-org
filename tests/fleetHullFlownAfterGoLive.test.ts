// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeFleetDb, Row } from './fixtures/fleetDb';

// =============================================================================
// Decision 15: a hull that flew after the operation went live earns its hull allowance even if it left before the close, and
// its history says it flew. A lent hull RETURNED after go-live keeps its element (on the released hold), so the close's
// record counts it; one returned before go-live, or retired at any time (decision 16), leaves its element as before. The
// close writes a "flown" line for every hull it recorded, once an operation.
//
// `guardRecords` below is that trigger's WHERE written out as a witness over the fake's tables, so these tests show what
// the app leaves for it to read.
// =============================================================================

const h = vi.hoisted(() => ({
    db: null as unknown as FakeFleetDb,
    notified: [] as Array<Record<string, unknown>>,
    hangar: new Set<number>(),
    hook: null as null | ((call: { table: string; verb: string; filters: Array<[string, string, unknown]> }) => void),
}));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeFleetDb } = await import('./fixtures/fleetDb');
    const { loanFnsFor } = await import('./fixtures/fleetLoanFns');
    h.db = makeFleetDb({ rpc: loanFnsFor(() => h.db), intercept: (call) => { h.hook?.(call); return null; } });
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/db/notifications.js', async () => (await import('./fixtures/fleetSpine')).spineOn(() => h.db, () => h.notified as never));
vi.mock('../lib/db/opPhase.js', () => ({ memberSeesOperation: async () => true }));
vi.mock('../lib/db/permissionHolders.js', async (orig) => ({
    ...(await orig<typeof import('../lib/db/permissionHolders')>()),
    userHoldsPermission: async (_org: string, userId: number, permission: string) => permission === 'fleet:manage_own' && h.hangar.has(userId),
}));

const W = await import('./fixtures/fleetLoanWorld');
const { ORG, OP, M, HULL, A, HANGAR, L, due, loanHolds, isoIn, DAY, HOUR } = W;
const { cache } = await import('../lib/cache');
const loans = await import('../lib/db/fleetLoans');
const bookings = await import('../lib/db/fleetBookings');
const seats = await import('../lib/db/opSeats');
const reg = await import('../lib/db/fleetRegister');
const { ELEMENTS_CLEAR_WORDS } = await import('../lib/db/fleetElementClear');
const { DB_SECRET_TEXT } = await import('./fixtures/fleetDb');

const BORROWER = { ...W.BORROWER, permissions: ['fleet:manage_own', 'operations:view'] };
const OP_SAME = '77777777-7777-4777-8777-777777777777';
const SLOT = { a: 901, other: 904, same: 902 } as const;

const opRow = (id: string) => h.db.tables.operations.find((o) => o.id === id) as Row;
const windowOf = (id: string) => ({ startsAt: String(opRow(id).scheduled_start), endsAt: String(opRow(id).scheduled_end) });
const slot = (id: number) => h.db.tables.operation_ship_slots.find((s) => s.id === id) as Row;
const lend = () => loans.issueLoan({ organizationId: ORG, actor: A.peer, userShipId: HULL.workhorse, borrower: { kind: 'member', userId: L.borrower }, dueAt: due(5) });
const bring = (actor: Parameters<typeof seats.bringHull>[0]['actor'], slotId: number, operationId = OP, userShipId: number = HULL.workhorse) =>
    seats.bringHull({ hostOrgId: ORG, operationId, slotId, userShipId, window: windowOf(operationId), actor });
const giveBack = (loanId: string) => loans.returnLoan({ organizationId: ORG, actor: A.peer, loanId, outcome: 'as_left' });
const goLive = (id: string, at = isoIn(-HOUR)) => { opRow(id).active_start_time = at; };
const retire = () => reg.retireHull({ organizationId: ORG, actor: A.peer, userShipId: HULL.workhorse, reason: 'sold', confirmName: 'WORKHORSE' });
const archivedAt = () => (h.db.tables.user_ships.find((s) => s.id === HULL.workhorse) as Row).archived_at;
const flown = (operationId = OP) => (h.db.tables.fleet_hull_events ?? []).filter((e) => e.kind === 'flown' && e.operation_id === operationId).map((e) => e.user_ship_id).sort();

/**
 * 041's operations_settlement_guard at the move into Concluded, as a witness: each top-level element's hull from its booking
 * (the operation's own or a loan's hold) held at the close, released by a close, or released after go-live; each hull once.
 */
function guardRecords(operationId: string): void {
    const op = opRow(operationId);
    const live = typeof op.active_start_time === 'string' ? Date.parse(op.active_start_time) : null;
    const out = new Map<number, { ship_id: number; owner_id: number | null; via: string }>();
    for (const e of h.db.tables.operation_ship_slots.filter((s) => s.operation_id === operationId && s.parent_slot_id === null && s.fleet_booking_id)) {
        const b = h.db.tables.fleet_bookings.find((x) => x.id === e.fleet_booking_id && x.organization_id === ORG);
        const ship = b && h.db.tables.user_ships.find((s) => s.id === b.user_ship_id && s.organization_id === ORG);
        if (!b || !ship) continue;
        const counts = b.state === 'held' || (b.state === 'released' && b.ended_reason === 'operation_concluded')
            || (b.state === 'released' && live !== null && Date.parse(String(b.ended_at)) > live);
        const ours = (b.holder_kind === 'operation' && String(b.holder_id).toLowerCase() === operationId) || b.holder_kind === 'loan';
        if (!counts || !ours) continue;
        const via = b.holder_kind === 'loan' ? 'loan' : 'operation';
        if (!out.has(ship.id as number) || via === 'operation') out.set(ship.id as number, { ship_id: ship.id as number, owner_id: ship.org_owned ? null : ship.user_id as number, via });
    }
    op.closed_hulls = [...out.values()].sort((x, y) => x.ship_id - y.ship_id);
}
/** The close: the database records the hulls at the status change, then the app's conclude releases the bookings. */
async function close(operationId = OP): Promise<void> {
    opRow(operationId).status = 'Concluded';
    guardRecords(operationId);
    await bookings.releaseOperationBookings(ORG, operationId, 'operation_concluded', M.officer);
}

beforeEach(() => {
    W.seedLoanWorld(h.db);
    cache.clear();
    h.notified = [];
    h.hangar = new Set(HANGAR);
    h.hook = null;
    for (const o of h.db.tables.organizations) o.features = { fleet: { enabled: true }, operations: { enabled: true } };
    h.db.tables.operations.push({ ...opRow(OP), id: OP_SAME, name: 'SAME TIME' });
    h.db.tables.fleet_hull_events = [];
    h.db.tables.operation_ship_slots = [
        { id: SLOT.a, operation_id: OP, parent_slot_id: null, ship_id: null, fleet_booking_id: null, updated_at: isoIn(-DAY) },
        { id: SLOT.other, operation_id: OP, parent_slot_id: null, ship_id: null, fleet_booking_id: null, updated_at: isoIn(-DAY) },
        { id: SLOT.same, operation_id: OP_SAME, parent_slot_id: null, ship_id: null, fleet_booking_id: null, updated_at: isoIn(-DAY) },
    ];
});

describe('a lent hull returned after go-live earns its allowance and says flown', () => {
    it('the return keeps it on the live operation’s element (its hold released), the operation told; the close counts it and writes flown once', async () => {
        const { loanId } = await lend();
        const [hold] = loanHolds(h.db);
        await bring(BORROWER, SLOT.a);
        goLive(OP);
        h.db.emits = [];
        await giveBack(loanId);
        expect(slot(SLOT.a).fleet_booking_id).toBe(hold.id);
        expect(loanHolds(h.db)).toEqual([expect.objectContaining({ id: hold.id, state: 'released' })]);
        expect(h.db.emits.filter((e) => e.event === 'operation_update')).toEqual([expect.objectContaining({ payload: { operationId: OP } })]);
        // The board draws it as no longer held.
        expect((await seats.hullsForSlots(ORG, [{ id: SLOT.a, fleetBookingId: hold.id as string }])).get(SLOT.a)).toMatchObject({ userShipId: HULL.workhorse, held: false, returned: true });
        await close();
        expect(opRow(OP).closed_hulls).toEqual([{ ship_id: HULL.workhorse, owner_id: M.peer, via: 'loan' }]);
        expect(flown()).toEqual([HULL.workhorse]);
        // A reopen and a second close write no second line.
        opRow(OP).status = 'Active';
        await close();
        expect(flown()).toEqual([HULL.workhorse]);
    });

    it('returned BEFORE go-live: the element is cleared as before, nothing counted, nothing flown', async () => {
        const { loanId } = await lend();
        await bring(BORROWER, SLOT.a);
        await giveBack(loanId);
        expect(slot(SLOT.a).fleet_booking_id).toBeNull();
        goLive(OP, isoIn(0));
        await close();
        expect(opRow(OP).closed_hulls).toEqual([]);
        expect(flown()).toEqual([]);
    });

    it('only the live operation keeps it: an element of one not yet live is cleared in the same return', async () => {
        const { loanId } = await lend();
        const [hold] = loanHolds(h.db);
        await bring(BORROWER, SLOT.a);
        // The same hold on a second operation's element (seeded: one operation at a time is the writer's rule, not the return's).
        slot(SLOT.same).fleet_booking_id = hold.id;
        goLive(OP);
        h.db.emits = [];
        await giveBack(loanId);
        expect(slot(SLOT.a).fleet_booking_id).toBe(hold.id);
        expect(slot(SLOT.same).fleet_booking_id).toBeNull();
        expect(h.db.emits.filter((e) => e.event === 'operation_update').map((e) => e.payload.operationId).sort()).toEqual([OP, OP_SAME].sort());
    });

    it('decision 16 stands: a retire after go-live empties the element and the retired hull is not counted', async () => {
        await lend();
        await bring(BORROWER, SLOT.a);
        goLive(OP);
        await loans.endLoanBeforeRemoval(ORG, HULL.workhorse, A.peer, null);
        expect(slot(SLOT.a).fleet_booking_id).toBeNull();
        await close();
        expect(opRow(OP).closed_hulls).toEqual([]);
        expect(flown()).toEqual([]);
    });

    it('decision 16 after a return: a lent hull returned after go-live and then retired leaves its element, the operation told; the close does not count it', async () => {
        const { loanId } = await lend();
        const [hold] = loanHolds(h.db);
        await bring(BORROWER, SLOT.a);
        goLive(OP);
        await giveBack(loanId);
        expect(slot(SLOT.a).fleet_booking_id).toBe(hold.id);
        h.db.emits = [];
        await retire();
        expect(archivedAt()).toBeTruthy();
        expect(slot(SLOT.a).fleet_booking_id).toBeNull();
        expect(h.db.emits.filter((e) => e.event === 'operation_update')).toEqual([expect.objectContaining({ payload: { operationId: OP } })]);
        await close();
        expect(opRow(OP).closed_hulls).toEqual([]);
        expect(flown()).toEqual([]);
    });

    it('decision 16 after a release: its own hold released from Fleet after go-live and then retired is not counted either', async () => {
        const released = await bring(A.peer, SLOT.a);
        goLive(OP);
        await bookings.releaseFleetBooking({ organizationId: ORG, bookingId: released.bookingId, actor: A.peer });
        expect(slot(SLOT.a).fleet_booking_id).toBe(released.bookingId);
        await retire();
        expect(slot(SLOT.a).fleet_booking_id).toBeNull();
        await close();
        expect(opRow(OP).closed_hulls).toEqual([]);
        expect(flown()).toEqual([]);
    });

    it('a Concluded operation keeps the hull it recorded: a retire after the close leaves that element and its record as they were', async () => {
        const brought = await bring(A.peer, SLOT.a);
        goLive(OP);
        await close();
        expect(opRow(OP).closed_hulls).toEqual([{ ship_id: HULL.workhorse, owner_id: M.peer, via: 'operation' }]);
        h.db.emits = [];
        await retire();
        expect(slot(SLOT.a).fleet_booking_id).toBe(brought.bookingId);
        expect(opRow(OP).closed_hulls).toEqual([{ ship_id: HULL.workhorse, owner_id: M.peer, via: 'operation' }]);
        expect(h.db.emits.filter((e) => e.event === 'operation_update')).toEqual([]);
    });

    /** The close commits as the retire's element write is sent (`before`) or just after it lands (`after`). */
    const closeDuringRetire = (when: 'before' | 'after') => {
        let fired = false;
        h.hook = (call) => {
            if (fired) return;
            const write = call.table === 'operation_ship_slots' && call.verb === 'update' && call.filters.some((f) => f[0] === 'in' && f[1] === 'operation_id');
            const reread = call.table === 'operations' && call.verb === 'select' && slot(SLOT.a).fleet_booking_id === null;
            if (when === 'before' ? !write : !reread) return;
            fired = true;
            opRow(OP).status = 'Concluded';
            guardRecords(OP);
        };
        return () => fired;
    };

    it('a retire racing the close: a close landing between its read and its write keeps the hull it recorded on its element', async () => {
        const { loanId } = await lend();
        const [hold] = loanHolds(h.db);
        await bring(BORROWER, SLOT.a);
        goLive(OP);
        await giveBack(loanId);
        h.db.emits = [];
        const fired = closeDuringRetire('before');
        await retire();
        h.hook = null;
        expect(fired()).toBe(true);
        expect(archivedAt()).toBeTruthy();
        await bookings.releaseOperationBookings(ORG, OP, 'operation_concluded', M.officer);
        expect({ element: slot(SLOT.a).fleet_booking_id, record: opRow(OP).closed_hulls, flown: flown() })
            .toEqual({ element: hold.id, record: [{ ship_id: HULL.workhorse, owner_id: M.peer, via: 'loan' }], flown: [HULL.workhorse] });
        expect(h.db.emits.filter((e) => e.event === 'operation_update' && (e.payload as { operationId?: string }).operationId === OP).length).toBeLessThanOrEqual(1);
    });

    it('a retire racing the close: a close landing after its write recorded nothing, so the element stays empty', async () => {
        const { loanId } = await lend();
        await bring(BORROWER, SLOT.a);
        goLive(OP);
        await giveBack(loanId);
        const fired = closeDuringRetire('after');
        await retire();
        h.hook = null;
        expect(fired()).toBe(true);
        expect({ element: slot(SLOT.a).fleet_booking_id, record: opRow(OP).closed_hulls }).toEqual({ element: null, record: [] });
    });

    it('the elements unread: the retire is refused in words and the hull stays live, its element untouched', async () => {
        const { loanId } = await lend();
        const [hold] = loanHolds(h.db);
        await bring(BORROWER, SLOT.a);
        goLive(OP);
        await giveBack(loanId);
        h.db.failNext.push({ table: 'operation_ship_slots', verb: 'select' });
        const out = await retire().then(() => null, (e: Error) => e.message);
        expect(out).toBe(ELEMENTS_CLEAR_WORDS);
        expect(out).not.toContain(DB_SECRET_TEXT);
        expect(archivedAt()).toBeNull();
        expect(slot(SLOT.a).fleet_booking_id).toBe(hold.id);
    });
});

describe('the close writes flown for every hull it recorded', () => {
    it('its own booking held at the close and one its owner released after go-live: both flown, once each', async () => {
        await seats.bringHull({ hostOrgId: ORG, operationId: OP, slotId: SLOT.other, userShipId: HULL.apollo, window: windowOf(OP), actor: A.officer });
        const released = await bring(A.peer, SLOT.a);
        goLive(OP);
        await bookings.releaseFleetBooking({ organizationId: ORG, bookingId: released.bookingId, actor: A.peer });
        await close();
        expect((opRow(OP).closed_hulls as Array<{ ship_id: number }>).map((x) => x.ship_id).sort()).toEqual([HULL.workhorse, HULL.apollo].sort());
        expect(flown()).toEqual([HULL.workhorse, HULL.apollo].sort());
        await close();
        expect(flown()).toEqual([HULL.workhorse, HULL.apollo].sort());
    });

    it('with the record unread, the holds this close released are still written flown (as before), never nothing', async () => {
        await seats.bringHull({ hostOrgId: ORG, operationId: OP, slotId: SLOT.other, userShipId: HULL.apollo, window: windowOf(OP), actor: A.officer });
        goLive(OP);
        opRow(OP).status = 'Concluded';
        h.db.failNext.push({ table: 'operations', verb: 'select' });
        await bookings.releaseOperationBookings(ORG, OP, 'operation_concluded', M.officer);
        expect(flown()).toEqual([HULL.apollo]);
    });
});

// A hull withdrawn on the seat board after go-live flew, so it earns its allowance. The operation's own booking is released
// (never cancelled, even with its window not yet open) and the element keeps it, drawn withdrawn; the close's record counts
// it. A loan's hold stands and its element is emptied: 057's trigger records that departure for the close.
describe('a hull withdrawn after go-live earns its allowance', () => {
    const withdraw = (actor: Parameters<typeof seats.withdrawHull>[0]['actor'], staff = false) =>
        seats.withdrawHull({ hostOrgId: ORG, operationId: OP, slotId: SLOT.a, actor, staff });
    const booking = (id: string) => h.db.tables.fleet_bookings.find((b) => b.id === id) as Row;

    it('its owner withdraws it after go-live: released (its window not yet open), kept on the element drawn withdrawn; the close counts it and writes flown once', async () => {
        const brought = await bring(A.peer, SLOT.a);
        expect(Date.parse(String(booking(brought.bookingId).starts_at))).toBeGreaterThan(Date.now());
        goLive(OP);
        expect(await withdraw(A.peer)).toEqual({ ended: true });
        expect(booking(brought.bookingId)).toMatchObject({ state: 'released', ended_reason: 'released', ended_by: M.peer });
        expect(slot(SLOT.a).fleet_booking_id).toBe(brought.bookingId);
        const drawn = (await seats.hullsForSlots(ORG, [{ id: SLOT.a, fleetBookingId: brought.bookingId }])).get(SLOT.a);
        expect(drawn).toMatchObject({ userShipId: HULL.workhorse, held: false });
        expect(drawn).not.toHaveProperty('returned');
        await close();
        expect(opRow(OP).closed_hulls).toEqual([{ ship_id: HULL.workhorse, owner_id: M.peer, via: 'operation' }]);
        expect(flown()).toEqual([HULL.workhorse]);
    });

    it('staff withdraw it after go-live: the same, the owner still counted', async () => {
        const brought = await bring(A.peer, SLOT.a);
        goLive(OP);
        await withdraw(A.officer, true);
        expect({ state: booking(brought.bookingId).state, element: slot(SLOT.a).fleet_booking_id }).toEqual({ state: 'released', element: brought.bookingId });
        await close();
        expect(opRow(OP).closed_hulls).toEqual([{ ship_id: HULL.workhorse, owner_id: M.peer, via: 'operation' }]);
    });

    it('before go-live as before: cancelled, the element emptied, nothing counted', async () => {
        const brought = await bring(A.peer, SLOT.a);
        await withdraw(A.peer);
        expect({ state: booking(brought.bookingId).state, element: slot(SLOT.a).fleet_booking_id }).toEqual({ state: 'cancelled', element: null });
        goLive(OP, isoIn(0));
        await close();
        expect(opRow(OP).closed_hulls).toEqual([]);
    });

    it('a lent hull its borrower withdraws after go-live: the hold stands and the element is emptied (057 records it for the close)', async () => {
        await lend();
        const [hold] = loanHolds(h.db);
        await bring(BORROWER, SLOT.a);
        goLive(OP);
        expect(await withdraw(BORROWER)).toEqual({ ended: false });
        expect({ state: loanHolds(h.db)[0].state, element: slot(SLOT.a).fleet_booking_id }).toEqual({ state: 'held', element: null });
        expect(hold.id).toBeTruthy();
    });

    it('the operation unread: the withdraw is refused and nothing moves', async () => {
        const brought = await bring(A.peer, SLOT.a);
        goLive(OP);
        h.db.failNext.push({ table: 'operations', verb: 'select' });
        await expect(withdraw(A.peer)).rejects.toThrow('Failed to read the operation');
        expect({ state: booking(brought.bookingId).state, element: slot(SLOT.a).fleet_booking_id }).toEqual({ state: 'held', element: brought.bookingId });
    });
});

// The same answer through Fleet › Bookings ("Cancel the booking", fleet:cancel_booking): an operation's booking whose operation
// went live is released, never cancelled, and its element keeps it, so the close counts the hull that flew.
describe('a hull taken back on Fleet › Bookings after go-live earns its allowance', () => {
    const cancel = (bookingId: string, actor: Parameters<typeof bookings.cancelFleetBooking>[0]['actor'] = A.peer) =>
        bookings.cancelFleetBooking({ organizationId: ORG, bookingId, actor });
    const booking = (id: string) => h.db.tables.fleet_bookings.find((b) => b.id === id) as Row;

    it('its owner cancels it after go-live: released (its window not yet open), the element keeps it; the close counts it once and writes flown once', async () => {
        const brought = await bring(A.peer, SLOT.a);
        expect(Date.parse(String(booking(brought.bookingId).starts_at))).toBeGreaterThan(Date.now());
        goLive(OP);
        expect(await cancel(brought.bookingId)).toMatchObject({ id: brought.bookingId, state: 'released' });
        expect(booking(brought.bookingId)).toMatchObject({ state: 'released', ended_reason: 'released', ended_by: M.peer });
        expect(slot(SLOT.a).fleet_booking_id).toBe(brought.bookingId);
        await close();
        expect(opRow(OP).closed_hulls).toEqual([{ ship_id: HULL.workhorse, owner_id: M.peer, via: 'operation' }]);
        expect(flown()).toEqual([HULL.workhorse]);
    });

    it('fleet staff cancel it after go-live: the same, the owner still counted', async () => {
        const brought = await bring(A.peer, SLOT.a);
        goLive(OP);
        await cancel(brought.bookingId, A.officer);
        expect(booking(brought.bookingId).state).toBe('released');
        await close();
        expect(opRow(OP).closed_hulls).toEqual([{ ship_id: HULL.workhorse, owner_id: M.peer, via: 'operation' }]);
    });

    it('before go-live as before: cancelled, nothing counted', async () => {
        const brought = await bring(A.peer, SLOT.a);
        await cancel(brought.bookingId);
        expect(booking(brought.bookingId)).toMatchObject({ state: 'cancelled', ended_reason: 'cancelled' });
        goLive(OP, isoIn(0));
        await close();
        expect(opRow(OP).closed_hulls).toEqual([]);
    });

    it('a booking that is not an operation\'s is cancelled as before, no operation read', async () => {
        const brought = await bring(A.peer, SLOT.a);
        goLive(OP);
        booking(brought.bookingId).holder_kind = 'owner_reserved';
        h.db.failNext.push({ table: 'operations', verb: 'select' });
        expect(await cancel(brought.bookingId)).toMatchObject({ state: 'cancelled' });
    });

    it('the operation unread: the cancel is refused and nothing moves', async () => {
        const brought = await bring(A.peer, SLOT.a);
        goLive(OP);
        h.db.failNext.push({ table: 'operations', verb: 'select' });
        await expect(cancel(brought.bookingId)).rejects.toThrow('Failed to read the operation');
        expect(booking(brought.bookingId).state).toBe('held');
    });
});

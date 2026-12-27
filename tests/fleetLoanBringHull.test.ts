// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeFleetDb, Row } from './fixtures/fleetDb';

// =============================================================================
// Bring a hull for the borrower: a borrowed hull rides an operation on the LOAN'S OWN hold, only inside the loan; outside
// it is refused in words; one operation at a time; the operation's close leaves the loan's hold standing; the loan's end (a
// return, a retire) takes the hull off the element; the owner's route over a lent hull is refused by the hold; a Client
// borrower (by role id) and anyone else are refused.
// =============================================================================

const h = vi.hoisted(() => ({
    db: null as unknown as FakeFleetDb,
    notified: [] as Array<Record<string, unknown>>,
    hangar: new Set<number>(),
}));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeFleetDb } = await import('./fixtures/fleetDb');
    const { loanFnsFor } = await import('./fixtures/fleetLoanFns');
    h.db = makeFleetDb({ rpc: loanFnsFor(() => h.db) });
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
const { ORG, OP, M, HULL, A, HANGAR, L, due, refusalOf, loanHolds, openLoans, isoIn, DAY, HOUR } = W;
const { cache } = await import('../lib/cache');
const loans = await import('../lib/db/fleetLoans');
const bookings = await import('../lib/db/fleetBookings');
const seats = await import('../lib/db/opSeats');

/** The borrower: keeps a hangar and reads operations, never the fleet. */
const BORROWER = { ...W.BORROWER, permissions: ['fleet:manage_own', 'operations:view'] };
const OP_SAME = '77777777-7777-4777-8777-777777777777';
const OP_LATER = '88888888-8888-4888-8888-888888888888';
const SLOT = { a: 901, b: 902, c: 903, other: 904 } as const;

const opRow = (id: string) => h.db.tables.operations.find((o) => o.id === id) as Row;
const windowOf = (id: string) => ({ startsAt: String(opRow(id).scheduled_start), endsAt: String(opRow(id).scheduled_end) });
const slot = (id: number) => h.db.tables.operation_ship_slots.find((s) => s.id === id) as Row;
const lend = (days = 5) => loans.issueLoan({ organizationId: ORG, actor: A.peer, userShipId: HULL.workhorse, borrower: { kind: 'member', userId: L.borrower }, dueAt: due(days) });
const bring = (actor: Parameters<typeof seats.bringHull>[0]['actor'], slotId: number, operationId = OP, userShipId: number = HULL.workhorse) =>
    seats.bringHull({ hostOrgId: ORG, operationId, slotId, userShipId, window: windowOf(operationId), actor });
const operationBookings = () => h.db.tables.fleet_bookings.filter((b) => b.holder_kind === 'operation');

beforeEach(() => {
    W.seedLoanWorld(h.db);
    cache.clear();
    h.notified = [];
    h.hangar = new Set(HANGAR);
    for (const o of h.db.tables.organizations) o.features = { fleet: { enabled: true }, operations: { enabled: true } };
    const base = opRow(OP);
    h.db.tables.operations.push(
        { ...base, id: OP_SAME, name: 'SAME TIME' },
        { ...base, id: OP_LATER, name: 'LATER ON', scheduled_start: isoIn(3 * DAY), scheduled_end: isoIn(3 * DAY + 2 * HOUR) },
    );
    h.db.tables.operation_ship_slots = [
        { id: SLOT.a, operation_id: OP, parent_slot_id: null, ship_id: null, fleet_booking_id: null, updated_at: isoIn(-DAY) },
        { id: SLOT.b, operation_id: OP_SAME, parent_slot_id: null, ship_id: null, fleet_booking_id: null, updated_at: isoIn(-DAY) },
        { id: SLOT.c, operation_id: OP_LATER, parent_slot_id: null, ship_id: null, fleet_booking_id: null, updated_at: isoIn(-DAY) },
        { id: SLOT.other, operation_id: OP, parent_slot_id: null, ship_id: null, fleet_booking_id: null, updated_at: isoIn(-DAY) },
    ];
});

describe('the borrower brings it inside the loan, on the loan’s own hold', () => {
    it('the element points at the hold; no booking of the borrower’s is written; the hold stands', async () => {
        await lend();
        const [hold] = loanHolds(h.db);
        const r = await bring(BORROWER, SLOT.a);
        expect(r.bookingId).toBe(hold.id);
        expect(slot(SLOT.a)).toMatchObject({ fleet_booking_id: hold.id, ship_id: 3 });
        expect(operationBookings()).toHaveLength(0);
        expect(loanHolds(h.db)).toEqual([expect.objectContaining({ id: hold.id, state: 'held' })]);
    });

    it('outside the loan it is refused in words, and nothing is written', async () => {
        await lend(1);
        expect(await refusalOf(bring(BORROWER, SLOT.a))).toMatchObject({ code: 'OUTSIDE_LOAN', status: 409, words: 'That operation is outside your loan period.' });
        expect(slot(SLOT.a).fleet_booking_id).toBeNull();
        expect(operationBookings()).toHaveLength(0);
    });

    it('one operation at a time: another element over the same window is refused; a later operation inside the loan is not', async () => {
        await lend();
        const [hold] = loanHolds(h.db);
        await bring(BORROWER, SLOT.a);
        expect(await refusalOf(bring(BORROWER, SLOT.b, OP_SAME))).toMatchObject({ code: 'LOAN_ON_OPERATION', words: 'The ship is on another operation at that time.' });
        expect(slot(SLOT.b).fleet_booking_id).toBeNull();
        await bring(BORROWER, SLOT.c, OP_LATER);
        expect(slot(SLOT.c).fleet_booking_id).toBe(hold.id);
    });

    it('a borrower moved to the Client role (by its id) is refused the ONE "Ship not found."; nothing is pointed', async () => {
        await lend();
        (h.db.tables.users.find((u) => u.id === L.borrower) as Row).role_id = 1;
        cache.clear();
        expect(await refusalOf(bring(BORROWER, SLOT.a))).toMatchObject({ kind: 'security', words: 'Ship not found.' });
        expect(slot(SLOT.a).fleet_booking_id).toBeNull();
    });

    it('anyone else takes the owner’s route: a member who is not the borrower is refused, the owner meets the loan’s hold', async () => {
        await lend();
        const notBorrower = { ...A.owner, permissions: [...A.owner.permissions] };
        expect(await refusalOf(bring(notBorrower, SLOT.a))).toMatchObject({ kind: 'security', words: "Only the hull's owner can book it." });
        expect(await refusalOf(bring(A.peer, SLOT.a))).toMatchObject({ words: 'The ship is on loan for that time.' });
        expect(slot(SLOT.a).fleet_booking_id).toBeNull();
        expect(operationBookings()).toHaveLength(0);
    });
});

describe('loanHoldToBring’s own guards (each refuses before the hold is read)', () => {
    const ask = (over: Partial<Parameters<typeof loans.loanHoldToBring>[0]> = {}) =>
        loans.loanHoldToBring({ organizationId: ORG, actor: BORROWER, userShipId: HULL.workhorse, operationId: OP, slotId: SLOT.a, ...windowOf(OP), ...over });

    it('the borrower answers inside the loan (the control)', async () => {
        await lend();
        await expect(ask()).resolves.toEqual({ bookingId: loanHolds(h.db)[0].id, userShipId: HULL.workhorse });
    });

    it('an operation the borrower may not see is the ONE "Operation not found."', async () => {
        await lend();
        expect(await refusalOf(ask({ actor: { ...BORROWER, permissions: ['fleet:manage_own'] } }))).toMatchObject({ kind: 'security', words: 'Operation not found.' });
    });

    it('a concluded operation is refused in words', async () => {
        await lend();
        opRow(OP).status = 'Concluded';
        expect(await refusalOf(ask())).toMatchObject({ kind: 'error', words: 'That operation has concluded.' });
    });

    it('a destroyed lent hull is refused in words', async () => {
        await lend();
        (h.db.tables.user_ships.find((s) => s.id === HULL.workhorse) as Row).condition = 'destroyed';
        expect(await refusalOf(ask())).toMatchObject({ code: 'HULL_DESTROYED' });
    });

    it('a window already ended is refused in words', async () => {
        await lend();
        expect(await refusalOf(ask({ startsAt: isoIn(-2 * HOUR), endsAt: isoIn(-HOUR) }))).toMatchObject({ kind: 'error', words: 'That window has already ended.' });
    });
});

describe('an operation that moves, or concludes, with a borrowed hull on it', () => {
    it('a move past the loan is refused in words and nothing moves; a move inside the loan goes', async () => {
        await lend(5);
        const [hold] = loanHolds(h.db);
        await bring(BORROWER, SLOT.a);
        await expect(bookings.moveOperationBookings(ORG, OP, isoIn(6 * DAY), isoIn(6 * DAY + 2 * HOUR))).rejects.toThrow(bookings.MOVE_BOOKINGS_WORDS.loan);
        await expect(bookings.moveOperationBookings(ORG, OP, null, null)).rejects.toThrow(bookings.MOVE_BOOKINGS_WORDS.window);
        expect(slot(SLOT.a).fleet_booking_id).toBe(hold.id);
        expect(loanHolds(h.db)).toEqual([expect.objectContaining({ id: hold.id, starts_at: hold.starts_at, ends_at: hold.ends_at })]);
        await expect(bookings.moveOperationBookings(ORG, OP, isoIn(3 * DAY), isoIn(3 * DAY + 2 * HOUR))).resolves.toBe(0);
    });

    it('a due date brought in before the end of an operation the lent hull rides is refused in words; after it, it stands', async () => {
        const { loanId } = await lend(5);
        await bring(BORROWER, SLOT.a);
        const dueBefore = openLoans(h.db)[0].due_at;
        expect(await refusalOf(loans.extendLoan({ organizationId: ORG, actor: A.peer, loanId, dueAt: due(1) })))
            .toMatchObject({ code: 'LOAN_RIDDEN', status: 409, words: 'The ship is on an operation past that date. Select a later date.' });
        expect(openLoans(h.db)[0].due_at).toBe(dueBefore);
        const after = due(3);
        await expect(loans.extendLoan({ organizationId: ORG, actor: A.peer, loanId, dueAt: after })).resolves.toMatchObject({ dueAt: after });
    });

    it('an operation with no borrowed hull moves as before', async () => {
        await lend(5);
        await expect(bookings.moveOperationBookings(ORG, OP, isoIn(6 * DAY), isoIn(6 * DAY + 2 * HOUR))).resolves.toBe(0);
    });

    describe('a hull the operation booked meets the loan bar at its new window, as a new booking would', () => {
        const apolloHold = () => operationBookings().find((b) => b.user_ship_id === HULL.apollo) as Row;
        const bookApollo = () => seats.bringHull({ hostOrgId: ORG, operationId: OP, slotId: SLOT.other, userShipId: HULL.apollo, window: windowOf(OP), actor: A.officer });
        const later = (at = isoIn(3 * DAY)) => bookings.moveOperationBookings(ORG, OP, at, new Date(Date.parse(at) + 2 * HOUR).toISOString());

        it('the control: a live hull moves with the operation', async () => {
            await bookApollo();
            const at = isoIn(3 * DAY);
            await expect(later(at)).resolves.toBe(1);
            expect(apolloHold().starts_at).toBe(at);
        });

        it('a destroyed hull refuses the move in words, nothing moved', async () => {
            await bookApollo();
            const before = apolloHold().starts_at;
            (h.db.tables.user_ships.find((s) => s.id === HULL.apollo) as Row).condition = 'destroyed';
            await expect(later()).rejects.toThrow(bookings.MOVE_BOOKINGS_WORDS.destroyed);
            expect(apolloHold().starts_at).toBe(before);
        });

        it('a hull out on loan and overdue refuses the move in words, nothing moved', async () => {
            await bookApollo();
            const before = apolloHold().starts_at;
            await lend(5);
            const [loan] = openLoans(h.db);
            h.db.tables.fleet_loans.push({ ...loan, id: 'abababab-0000-4000-8000-00000000000a', user_ship_id: HULL.apollo, due_at: isoIn(-DAY) });
            await expect(later()).rejects.toThrow(bookings.MOVE_BOOKINGS_WORDS.overdue);
            expect(apolloHold().starts_at).toBe(before);
        });
    });

    it('an operation concluded early no longer holds the borrowed hull over its old window', async () => {
        await lend();
        const [hold] = loanHolds(h.db);
        await bring(BORROWER, SLOT.a);
        opRow(OP).status = 'Concluded';
        await bookings.releaseOperationBookings(ORG, OP, 'operation_concluded', M.officer);
        await bring(BORROWER, SLOT.b, OP_SAME);
        expect(slot(SLOT.b).fleet_booking_id).toBe(hold.id);
    });
});

describe('the operation’s close and the loan’s end', () => {
    it('the operation’s conclusion releases its own bookings and leaves the loan’s hold standing', async () => {
        await lend();
        await bring(BORROWER, SLOT.a);
        // A hull the operation booked itself, beside it: that one is released (the control).
        await seats.bringHull({ hostOrgId: ORG, operationId: OP, slotId: SLOT.other, userShipId: HULL.apollo, window: windowOf(OP), actor: A.officer });
        await bookings.releaseOperationBookings(ORG, OP, 'operation_concluded', M.officer);
        expect(operationBookings()).toEqual([expect.objectContaining({ user_ship_id: HULL.apollo, state: 'released' })]);
        expect(loanHolds(h.db)).toEqual([expect.objectContaining({ state: 'held' })]);
        expect(openLoans(h.db)).toHaveLength(1);
    });

    it('a return takes the hull off the element (the operation told, id only); an element on another booking keeps its hull', async () => {
        const { loanId } = await lend();
        await bring(BORROWER, SLOT.a);
        const theirs = await seats.bringHull({ hostOrgId: ORG, operationId: OP, slotId: SLOT.other, userShipId: HULL.apollo, window: windowOf(OP), actor: A.officer });
        h.db.emits = [];
        await loans.returnLoan({ organizationId: ORG, actor: A.peer, loanId, outcome: 'as_left' });
        expect(slot(SLOT.a).fleet_booking_id).toBeNull();
        expect(slot(SLOT.other).fleet_booking_id).toBe(theirs.bookingId);
        expect(h.db.emits.filter((e) => e.event === 'operation_update')).toEqual([expect.objectContaining({ payload: { operationId: OP } })]);
    });

    it('a retire’s end of the loan empties the element too', async () => {
        await lend();
        await bring(BORROWER, SLOT.a);
        await loans.endLoanBeforeRemoval(ORG, HULL.workhorse, A.peer, null);
        expect(slot(SLOT.a).fleet_booking_id).toBeNull();
    });

    it('the borrower withdraws it: the element is cleared and the loan’s hold stands; a member who is neither is refused', async () => {
        await lend();
        await bring(BORROWER, SLOT.a);
        expect(await refusalOf(seats.withdrawHull({ hostOrgId: ORG, operationId: OP, slotId: SLOT.a, actor: A.owner, staff: false }))).toMatchObject({ kind: 'security' });
        expect(slot(SLOT.a).fleet_booking_id).not.toBeNull();
        await expect(seats.withdrawHull({ hostOrgId: ORG, operationId: OP, slotId: SLOT.a, actor: BORROWER, staff: false })).resolves.toEqual({ ended: false });
        expect(slot(SLOT.a).fleet_booking_id).toBeNull();
        expect(loanHolds(h.db)).toEqual([expect.objectContaining({ state: 'held' })]);
    });
});

describe('Bring a hull’s menu (useHangarHulls bringableHulls)', () => {
    // One due date for the fixture and the assertion (two clock reads can straddle a millisecond under load).
    const DUE3 = due(3);
    const own = (id: number, extra: Record<string, unknown> = {}) => ({ id, name: `OWN ${id}`, archived: null, lentOut: false, ...extra }) as never;
    const view = (over: Record<string, unknown> = {}) => ({
        hulls: { status: 'ok', rows: [own(1), own(2, { lentOut: true }), own(3), own(4, { archived: { at: isoIn(-DAY), reason: 'sold' } })], can: {} },
        outOnLoan: { status: 'ok', rows: [{ userShipId: 2, loan: {} }, { userShipId: 3, loan: {} }] },
        lentToYou: { status: 'ok', rows: [{ hull: own(9), loan: { dueAt: DUE3 } }] },
        ahead: { status: 'ok', rows: [] }, summary: { status: 'unavailable' },
        ...over,
    }) as never;

    it('the owner’s lent hull leaves the menu; a hull lent to the viewer joins it, marked with its due date', async () => {
        const { bringableHulls } = await import('../components/views/fleet/useHangarHulls');
        const rows = bringableHulls(view()) ?? [];
        expect(rows.map((r) => r.id)).toEqual([1, 9]);
        expect(rows[1].lent).toEqual({ dueAt: DUE3 });
        expect(rows[0].lent).toBeUndefined();
    });

    it('with the loans block unread, the Lent out marker still keeps a lent hull out; nothing lent to the viewer is guessed in', async () => {
        const { bringableHulls } = await import('../components/views/fleet/useHangarHulls');
        const rows = bringableHulls(view({ outOnLoan: { status: 'unavailable' }, lentToYou: { status: 'unavailable' } })) ?? [];
        expect(rows.map((r) => r.id)).toEqual([1, 3]);
        expect(bringableHulls(view({ hulls: { status: 'unavailable' } }))).toBeNull();
    });

    it('The menu marks the hulls lent to the viewer unread, so a borrower with none of their own is never told "no hull"', async () => {
        const { bringMenu } = await import('../components/views/fleet/useHangarHulls');
        expect(bringMenu(view())).toMatchObject({ status: 'ok', lentUnread: false });
        const noneOwn = { hulls: { status: 'ok', rows: [], can: {} }, outOnLoan: { status: 'ok', rows: [] } };
        expect(bringMenu(view({ ...noneOwn, lentToYou: { status: 'unavailable' } }))).toEqual({ status: 'ok', rows: [], lentUnread: true });
        expect(bringMenu(view({ ...noneOwn, lentToYou: { status: 'ok', rows: [] } }))).toEqual({ status: 'ok', rows: [], lentUnread: false });
        expect(bringMenu(view({ hulls: { status: 'unavailable' } }))).toEqual({ status: 'unavailable' });
    });
});

// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeFleetDb } from './fixtures/fleetDb';

// =============================================================================
// A loan's hold: the loan, its hold and the marker in one call; an operation's hold and a loan's refuse each other; extend
// moves it, the return releases it, only the loan ends it; retire ends the loan before the archive; an overdue loan and a
// destroyed hull refuse every new window; the owner leaving mid-loan keeps the loan, its hold and the marker, and their
// owed row is owed again to fleet staff (fleetMemberGone).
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
const { ORG, OP, M, HULL, A, HANGAR, due, refusalOf, openLoans, loanHolds, isoIn, DAY, HOUR } = W;
const { cache } = await import('../lib/cache');
const loans = await import('../lib/db/fleetLoans');
const reg = await import('../lib/db/fleetRegister');
const bookings = await import('../lib/db/fleetBookings');
const req = await import('../lib/db/fleetRequests');
const { runFleetClock } = await import('../lib/db/sweeps/fleet');
const { fleetMemberGone } = await import('../lib/db/fleetGone');
const { openOwed, STAFF } = await import('./fixtures/fleetSpine');

const lend = (actor: typeof A.owner, userShipId: number, borrowerId: number, days = 5) =>
    loans.issueLoan({ organizationId: ORG, actor, userShipId, borrower: { kind: 'member', userId: borrowerId }, dueAt: due(days) });
const hull = (id: number) => h.db.tables.user_ships.find((r) => r.id === id) as Record<string, unknown>;
const reserve = (actor: typeof A.owner, userShipId: number, fromMs: number, toMs: number) =>
    bookings.createFleetBooking({ organizationId: ORG, userShipId, holderKind: 'owner_reserved', startsAt: isoIn(fromMs), endsAt: isoIn(toMs), actor });

beforeEach(() => {
    W.seedLoanWorld(h.db);
    cache.clear();
    h.notified = [];
    h.hangar = new Set(HANGAR);
});

describe('one call: the loan, its hold and the marker', () => {
    it('fleet_lend writes them together; the writer itself touches neither the bookings nor the hull', async () => {
        const { loanId } = await lend(A.peer, HULL.workhorse, M.owner);
        const [hold] = loanHolds(h.db);
        expect(hold).toMatchObject({ state: 'held', holder_id: loanId, user_ship_id: HULL.workhorse });
        expect(Date.parse(String(hold.ends_at))).toBe(Date.parse(String(openLoans(h.db)[0].due_at)));
        expect(hull(HULL.workhorse)).toMatchObject({ lent_out: true, status: 'Lent' });
        expect(h.db.tables.fleet_hull_events.filter((e) => e.kind === 'loan')).toEqual([expect.objectContaining({ from_label: 'Here', to_label: 'Lent' })]);
        expect(h.db.writes('fleet_bookings')).toHaveLength(0);
        expect(h.db.writes('user_ships')).toHaveLength(0);
    });
});

describe('an operation’s hold and a loan’s refuse each other', () => {
    it('a lend over a held booking is refused in words, naming the operation only to a viewer who may see it', async () => {
        const op = h.db.tables.operations.find((o) => o.id === OP) as Record<string, unknown>;
        await bookings.createFleetBooking({ organizationId: ORG, userShipId: HULL.apollo, holderKind: 'operation', operationId: OP, startsAt: String(op.scheduled_start), endsAt: String(op.scheduled_end), actor: A.officer });
        expect(await refusalOf(lend(A.officer, HULL.apollo, M.peer))).toMatchObject({ code: 'LOAN_CLASH', status: 409, words: 'The ship is booked for that time, for RUSTED CROWN.' });
        await reserve(A.peer, HULL.workhorse, DAY, 2 * DAY);
        expect(await refusalOf(lend(A.officer, HULL.workhorse, M.owner))).toMatchObject({ code: 'LOAN_CLASH', words: 'The ship is booked for that time.' });
        expect(openLoans(h.db)).toHaveLength(0);
        expect(hull(HULL.workhorse).lent_out).toBe(false);
    });

    it('a booking over a loan’s window reads "The ship is on loan for that time.", never the borrower', async () => {
        await lend(A.officer, HULL.apollo, M.peer);
        const r = await refusalOf(bookings.createFleetBooking({ organizationId: ORG, userShipId: HULL.apollo, holderKind: 'operation', operationId: OP, startsAt: isoIn(2 * DAY), endsAt: isoIn(2 * DAY + 3 * HOUR), actor: A.officer }));
        expect(r.words).toBe('The ship is on loan for that time.');
        expect(r.words).not.toMatch(/Tom|Halloran/);
        // After its due date the window is free.
        await expect(bookings.createFleetBooking({ organizationId: ORG, userShipId: HULL.apollo, holderKind: 'operation', operationId: OP, startsAt: isoIn(6 * DAY), endsAt: isoIn(6 * DAY + HOUR), actor: A.officer })).resolves.toMatchObject({ state: 'held' });
    });

    it('a request whose window the loan holds is refused in words before the owner is asked', async () => {
        await lend(A.peer, HULL.workhorse, M.owner);
        expect(await refusalOf(req.requestBooking({ organizationId: ORG, userShipId: HULL.workhorse, operationId: OP, actor: A.officer })))
            .toMatchObject({ code: 'LOAN_HELD', words: 'The ship is on loan for that time.' });
        expect(h.db.tables.fleet_bookings.filter((b) => b.state === 'requested')).toHaveLength(0);
    });
});

describe('extend, return, and only the loan ends its hold', () => {
    it('an extension moves the hold; one into another hold is refused and changes nothing', async () => {
        const { loanId } = await lend(A.peer, HULL.workhorse, M.owner, 3);
        const { dueAt } = await loans.extendLoan({ organizationId: ORG, actor: A.peer, loanId, dueAt: due(6) });
        expect(Date.parse(String(loanHolds(h.db)[0].ends_at))).toBe(Date.parse(dueAt));
        expect(openLoans(h.db)[0].extended_count).toBe(1);
        await reserve(A.peer, HULL.workhorse, 8 * DAY, 9 * DAY);
        expect((await refusalOf(loans.extendLoan({ organizationId: ORG, actor: A.peer, loanId, dueAt: due(10) }))).code).toBe('LOAN_CLASH');
        expect(Date.parse(String(loanHolds(h.db)[0].ends_at))).toBe(Date.parse(dueAt));
        expect(openLoans(h.db)[0].extended_count).toBe(1);
    });

    it('the return releases the hold and takes the marker off', async () => {
        const { loanId } = await lend(A.peer, HULL.workhorse, M.owner);
        await loans.returnLoan({ organizationId: ORG, actor: A.peer, loanId, outcome: 'as_left' });
        expect(loanHolds(h.db)[0]).toMatchObject({ state: 'released' });
        expect(hull(HULL.workhorse)).toMatchObject({ lent_out: false, status: 'Active' });
        expect(openLoans(h.db)).toHaveLength(0);
    });

    it('cancelling or releasing the hold by its id is refused in words, and the loan stays open', async () => {
        await lend(A.peer, HULL.workhorse, M.owner);
        const holdId = String(loanHolds(h.db)[0].id);
        for (const end of [bookings.cancelFleetBooking, bookings.releaseFleetBooking]) {
            expect((await refusalOf(end({ organizationId: ORG, bookingId: holdId, actor: A.peer }))).words).toBe("Record the loan's return to end this booking.");
            expect((await refusalOf(end({ organizationId: ORG, bookingId: holdId, actor: A.officer }))).words).toBe("Record the loan's return to end this booking.");
        }
        expect(loanHolds(h.db)[0].state).toBe('held');
        expect(openLoans(h.db)).toHaveLength(1);
    });

    it('a hull hook never ends a loan’s hold: an owner leaving keeps the loan, its hold and lent_out, and the owed row is re-owed', async () => {
        const { loanId } = await lend(A.peer, HULL.workhorse, M.owner);
        await reserve(A.peer, HULL.workhorse, 8 * DAY, 9 * DAY);
        // Overdue, and the clock has owed the owner its return.
        (h.db.tables.fleet_loans[0] as Record<string, unknown>).due_at = isoIn(-HOUR);
        await runFleetClock();
        expect(openOwed(h.db, loanId)).toEqual([expect.objectContaining({ user_id: M.peer, type: 'fleet_loan_due' })]);
        // The departure's two Fleet steps: the owner's hull bookings, then fleetMemberGone.
        await bookings.cancelOwnerHullBookings(ORG, M.peer);
        await fleetMemberGone(ORG, M.peer);
        expect(loanHolds(h.db)[0].state).toBe('held');
        expect(h.db.tables.fleet_bookings.find((b) => b.holder_kind === 'owner_reserved')?.state).toBe('cancelled');
        expect(openLoans(h.db)).toHaveLength(1);
        expect(hull(HULL.workhorse).lent_out).toBe(true);
        expect(openOwed(h.db, loanId)).toEqual([expect.objectContaining({ user_id: STAFF, type: 'fleet_loan_due' })]);
    });

    it('retire ends the loan FIRST (its hold cancelled, the borrower told), then archives', async () => {
        await lend(A.peer, HULL.workhorse, M.owner);
        await reg.retireHull({ organizationId: ORG, actor: A.peer, userShipId: HULL.workhorse, reason: 'sold', confirmName: 'WORKHORSE' });
        const endAt = h.db.calls.findIndex((c) => c.table === 'rpc:fleet_end_loan');
        const archiveAt = h.db.calls.findIndex((c) => c.table === 'user_ships' && c.verb === 'update' && c.patch && 'archived_at' in c.patch);
        expect(endAt).toBeGreaterThan(-1);
        expect(endAt).toBeLessThan(archiveAt);
        expect(h.db.tables.fleet_loans[0]).toMatchObject({ return_outcome: 'retired' });
        expect(loanHolds(h.db)[0]).toMatchObject({ state: 'cancelled', ended_reason: 'hull_retired' });
        expect(hull(HULL.workhorse)).toMatchObject({ status: 'Sold', lent_out: false });
        expect(h.notified).toEqual(expect.arrayContaining([expect.objectContaining({ to: { users: [M.owner] }, type: 'fleet_loan_ended' })]));
    });
});

describe('what refuses every new window', () => {
    it('an open loan past its due date: "This ship\'s loan is overdue." for a booking, an element and a request', async () => {
        const { loanId } = await lend(A.peer, HULL.workhorse, M.owner);
        const loan = h.db.tables.fleet_loans.find((l) => l.id === loanId) as Record<string, unknown>;
        loan.due_at = isoIn(-HOUR);
        loanHolds(h.db)[0].ends_at = isoIn(-HOUR);
        const words = "This ship's loan is overdue.";
        expect(await refusalOf(reserve(A.peer, HULL.workhorse, 8 * DAY, 9 * DAY))).toMatchObject({ code: 'LOAN_OVERDUE', words });
        expect((await refusalOf(bookings.bookElementHull({ organizationId: ORG, elementId: 'e1e1e1e1-0000-4000-8000-000000000001', userShipId: HULL.workhorse, endsAt: isoIn(4 * HOUR), actor: A.peer }))).code).toBe('LOAN_OVERDUE');
        expect((await refusalOf(req.requestBooking({ organizationId: ORG, userShipId: HULL.workhorse, operationId: OP, actor: A.officer }))).code).toBe('LOAN_OVERDUE');
        expect(h.db.tables.fleet_bookings.filter((b) => b.holder_kind !== 'loan')).toHaveLength(0);
    });

    it('a destroyed hull is refused ("This ship is destroyed."); one that needs work still books, with its warning elsewhere', async () => {
        hull(HULL.albatross).condition = 'destroyed';
        expect(await refusalOf(reserve(A.owner, HULL.albatross, DAY, 2 * DAY))).toMatchObject({ code: 'HULL_DESTROYED', words: 'This ship is destroyed.' });
        expect((await refusalOf(bookings.bookElementHull({ organizationId: ORG, elementId: 'e1e1e1e1-0000-4000-8000-000000000002', userShipId: HULL.albatross, endsAt: isoIn(4 * HOUR), actor: A.owner }))).code).toBe('HULL_DESTROYED');
        hull(HULL.mercy).condition = 'destroyed';
        expect((await refusalOf(req.requestBooking({ organizationId: ORG, userShipId: HULL.mercy, operationId: OP, actor: A.officer }))).code).toBe('HULL_DESTROYED');
        hull(HULL.albatross).condition = 'needs_work';
        await expect(reserve(A.owner, HULL.albatross, DAY, 2 * DAY)).resolves.toMatchObject({ state: 'held' });
    });

    it('an approve meets the overdue loan: a request asked before the loan, answered once it is overdue, is refused and stays asked', async () => {
        const asked = await req.requestBooking({ organizationId: ORG, userShipId: HULL.workhorse, operationId: OP, actor: A.officer });
        expect(asked.state).toBe('requested');
        const { loanId } = await lend(A.peer, HULL.workhorse, M.owner, 1);
        (h.db.tables.fleet_loans.find((l) => l.id === loanId) as Record<string, unknown>).due_at = isoIn(-HOUR);
        loanHolds(h.db)[0].ends_at = isoIn(-HOUR);
        expect(await refusalOf(req.answerBooking({ organizationId: ORG, bookingId: asked.id, approve: true, actor: A.peer }))).toMatchObject({ code: 'LOAN_OVERDUE', words: "This ship's loan is overdue." });
        expect(h.db.tables.fleet_bookings.find((b) => b.id === asked.id)?.state).toBe('requested');
    });

    it('an approve meets a destroyed hull: a request on a hull destroyed since it was asked is refused and stays asked', async () => {
        const asked = await req.requestBooking({ organizationId: ORG, userShipId: HULL.mercy, operationId: OP, actor: A.officer });
        expect(asked.state).toBe('requested');
        hull(HULL.mercy).condition = 'destroyed';
        expect(await refusalOf(req.answerBooking({ organizationId: ORG, bookingId: asked.id, approve: true, actor: A.owner }))).toMatchObject({ code: 'HULL_DESTROYED', words: 'This ship is destroyed.' });
        expect(h.db.tables.fleet_bookings.find((b) => b.id === asked.id)?.state).toBe('requested');
    });
});

// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeFleetDb } from './fixtures/fleetDb';

// =============================================================================
// The Lent out marker and the loans; a hull is lent and comes back on its record), so lent_out is never set without a
// loan and never cleared with one open; name_borrower records who has a carried loan (039's backfill writes those;
// issued_at stays NULL, the hold runs from now, a clash refused in words, the owner told); lentOf reads the same on
// every read.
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
vi.mock('../lib/db/notifications.js', () => ({
    notify: async (input: Record<string, unknown>) => { h.notified.push(input); return { recipientIds: [], notificationIds: [] }; },
    resolveNotifications: async () => 0,
}));
vi.mock('../lib/db/opPhase.js', () => ({ memberSeesOperation: async () => true }));
vi.mock('../lib/db/permissionHolders.js', async (orig) => ({
    ...(await orig<typeof import('../lib/db/permissionHolders')>()),
    userHoldsPermission: async (_org: string, userId: number, permission: string) => permission === 'fleet:manage_own' && h.hangar.has(userId),
}));

const W = await import('./fixtures/fleetLoanWorld');
const { ORG, M, HULL, A, HANGAR, due, refusalOf, openLoans, loanHolds, rpcCalls, DAY } = W;
const { cache } = await import('../lib/cache');
const loans = await import('../lib/db/fleetLoans');
const reg = await import('../lib/db/fleetRegister');
const reads = await import('../lib/db/fleetReads');
const bookings = await import('../lib/db/fleetBookings');

const hull = (id: number) => h.db.tables.user_ships.find((r) => r.id === id) as Record<string, unknown>;
const mark = (actor: typeof A.owner, userShipId: number, lentOut: boolean) => reg.setMarkers({ organizationId: ORG, actor, userShipId, lentOut });
/** The invariant: a live hull reads lent exactly when it has an open loan. */
const invariantHolds = () => h.db.tables.user_ships.filter((s) => s.archived_at === null).every((s) =>
    (s.lent_out === true) === openLoans(h.db).some((l) => l.user_ship_id === s.id));

beforeEach(() => {
    W.seedLoanWorld(h.db);
    cache.clear();
    h.notified = [];
    h.hangar = new Set(HANGAR);
});

describe('Lent out is no switch: LEND_FROM_RECORD in words', () => {
    it('any lentOut, on or off, the same as now or not, at any rung, is refused in words and nothing is written', async () => {
        const before = h.db.writes('user_ships').length;
        for (const [actor, id, on] of [[A.owner, HULL.albatross, true], [A.owner, HULL.albatross, false], [A.owner, HULL.ghost, true], [A.officer, HULL.apollo, true]] as const) {
            expect(await refusalOf(mark(actor, id, on))).toEqual({ kind: 'renderable', code: 'LEND_FROM_RECORD', status: 409, words: "Lend it from the hull's record, and record its return there." });
        }
        expect(openLoans(h.db)).toHaveLength(0);
        expect(rpcCalls(h.db)).toBe(0);
        expect(h.db.writes('user_ships')).toHaveLength(before);
        expect(hull(HULL.albatross)).toMatchObject({ lent_out: false });
        expect(invariantHolds()).toBe(true);
    });

    it('it never ends a loan: a carried one and an issued one both stand, marked lent', async () => {
        await W.carry(h.db, M.owner, HULL.albatross);
        await loans.issueLoan({ organizationId: ORG, actor: A.peer, userShipId: HULL.workhorse, borrower: { kind: 'member', userId: M.owner }, dueAt: due(4) });
        expect((await refusalOf(mark(A.owner, HULL.albatross, false))).code).toBe('LEND_FROM_RECORD');
        expect((await refusalOf(mark(A.peer, HULL.workhorse, false))).code).toBe('LEND_FROM_RECORD');
        expect(openLoans(h.db)).toHaveLength(2);
        expect([hull(HULL.albatross).lent_out, hull(HULL.workhorse).lent_out]).toEqual([true, true]);
        expect(invariantHolds()).toBe(true);
    });

    it('In storage still moves on its own; beside a lentOut, nothing moves', async () => {
        await reg.setMarkers({ organizationId: ORG, actor: A.owner, userShipId: HULL.albatross, inStorage: true });
        expect(hull(HULL.albatross)).toMatchObject({ in_storage: true, lent_out: false });
        expect((await refusalOf(reg.setMarkers({ organizationId: ORG, actor: A.owner, userShipId: HULL.albatross, inStorage: false, lentOut: false }))).code).toBe('LEND_FROM_RECORD');
        expect(hull(HULL.albatross)).toMatchObject({ in_storage: true });
    });

    it('the marker’s own gate answers first: another member, or staff on a member’s hull, are refused as before', async () => {
        expect((await refusalOf(mark(A.peer, HULL.albatross, true))).kind).toBe('security');
        expect((await refusalOf(mark(A.officer, HULL.albatross, true))).kind).toBe('security');
        expect(openLoans(h.db)).toHaveLength(0);
    });
});

describe('name the borrower of a carried loan', () => {
    it('keeps it unrecorded with issued_at NULL, holds the hull from now to the due date, and tells the owner when staff record it', async () => {
        const carried = { id: await W.carry(h.db, M.owner, HULL.mercy) };
        await loans.nameBorrower({ organizationId: ORG, actor: A.officer, loanId: carried.id, borrowerId: M.peer, dueAt: due(5) });
        expect(openLoans(h.db)[0]).toMatchObject({ source: 'unrecorded', issued_at: null, borrower_user_id: M.peer });
        const [hold] = loanHolds(h.db);
        expect(hold).toMatchObject({ state: 'held', holder_id: carried.id });
        expect(Date.parse(String(hold.starts_at))).toBeLessThanOrEqual(Date.now());
        expect(h.notified).toEqual([expect.objectContaining({ to: { users: [M.owner] }, type: 'fleet_hull_changed', title: 'Fleet staff recorded who has MERCY' })]);
        // Once recorded, it is not recorded again.
        expect((await refusalOf(loans.nameBorrower({ organizationId: ORG, actor: A.owner, loanId: carried.id, borrowerId: M.peer, dueAt: due(5) }))).code).toBe('BORROWER_RECORDED');
    });

    it('a clash is refused in words, and nothing is recorded', async () => {
        await bookings.createFleetBooking({ organizationId: ORG, userShipId: HULL.albatross, holderKind: 'owner_reserved', startsAt: W.isoIn(2 * DAY), endsAt: W.isoIn(3 * DAY), actor: A.owner });
        const carried = { id: await W.carry(h.db, M.owner, HULL.albatross) };
        expect(await refusalOf(loans.nameBorrower({ organizationId: ORG, actor: A.owner, loanId: carried.id, borrowerId: M.peer, dueAt: due(5) })))
            .toMatchObject({ code: 'LOAN_CLASH', words: 'It is booked then.' });
        expect(openLoans(h.db)[0]).toMatchObject({ borrower_user_id: null, due_at: null });
        expect(loanHolds(h.db)).toHaveLength(0);
    });

    it('the owner recording it is not told of their own act; an issued loan is not "named"', async () => {
        await W.carry(h.db, M.owner, HULL.albatross);
        await loans.nameBorrower({ organizationId: ORG, actor: A.owner, loanId: openLoans(h.db)[0].id, borrowerId: M.peer, dueAt: due(3) });
        expect(h.notified).toHaveLength(0);
        const { loanId } = await loans.issueLoan({ organizationId: ORG, actor: A.peer, userShipId: HULL.workhorse, borrower: { kind: 'member', userId: M.owner }, dueAt: due(4) });
        expect((await refusalOf(loans.nameBorrower({ organizationId: ORG, actor: A.peer, loanId, borrowerId: M.officer, dueAt: due(4) }))).code).toBe('BORROWER_RECORDED');
    });
});

describe('lentOf reads the same on every read', () => {
    it('the register, the record and the hangar all read a marked hull lent, and not once it is back', async () => {
        const carriedId = await W.carry(h.db, M.owner, HULL.albatross);
        await loans.issueLoan({ organizationId: ORG, actor: A.peer, userShipId: HULL.workhorse, borrower: { kind: 'member', userId: M.owner }, dueAt: due(4) });
        const register = await reads.readRegister(ORG, A.officer);
        const lentIds = register.hulls.status === 'ok' ? register.hulls.rows.filter((r) => r.lentOut).map((r) => r.id).sort() : null;
        expect(lentIds).toEqual([HULL.albatross, HULL.workhorse].sort());
        expect(register.funnel.status === 'ok' && register.funnel.lent).toBe(2);
        expect((await reads.readHullRecord(ORG, A.owner, HULL.albatross, null))?.hull.lentOut).toBe(true);
        const hangar = await reads.readHangar(ORG, A.owner);
        expect(hangar.hulls.status === 'ok' && hangar.hulls.rows.find((r) => r.id === HULL.albatross)?.lentOut).toBe(true);
        // The owner's row carries the loan's own acts (loanCan): a carried loan is named or back, never nudged or extended.
        expect(hangar.outOnLoan).toMatchObject({ status: 'ok', rows: [{ userShipId: HULL.albatross, loan: { source: 'unrecorded' }, can: { returnLoan: true, nameBorrower: true, nudgeLoan: false, extendLoan: false } }] });
        await loans.returnLoan({ organizationId: ORG, actor: A.owner, loanId: carriedId, outcome: 'as_left' });
        expect((await reads.readHullRecord(ORG, A.owner, HULL.albatross, null))?.hull.lentOut).toBe(false);
    });
});

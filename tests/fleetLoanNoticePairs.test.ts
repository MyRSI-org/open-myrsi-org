// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeFleetDb, Row } from './fixtures/fleetDb';
import type { SpineInput } from './fixtures/fleetSpine';

// =============================================================================
// The owed `fleet_loan_due` row and every path that resolves it. The loan clock writes it (half 4) and the REAL writers
// end it: the return, an extension, the Lent out marker's end, a retire, a remove (the hull's hard delete), and the
// owner gone (closed, then owed again to fleet staff, never naming the hull; a second call re-owes nothing). A borrower
// gone leaves the loan and the owed row standing and tells each owner once.
// =============================================================================

const h = vi.hoisted(() => ({
    db: null as unknown as FakeFleetDb,
    sent: [] as SpineInput[],
    hangar: new Set<number>(),
    /** Runs once, just before the next owed fleet_loan_due row is written (after the clock's claim, or the owner's row closed). */
    hook: null as null | (() => Promise<void>),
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
vi.mock('../lib/db/notifications.js', async () => {
    const spine = (await import('./fixtures/fleetSpine')).spineOn(() => h.db, () => h.sent);
    return {
        ...spine,
        notify: async (input: SpineInput) => {
            if (h.hook && input.type === 'fleet_loan_due') { const run = h.hook; h.hook = null; await run(); }
            return spine.notify(input);
        },
    };
});
vi.mock('../lib/db/opPhase.js', () => ({ memberSeesOperation: async () => true }));
vi.mock('../lib/db/permissionHolders.js', async (orig) => ({
    ...(await orig<typeof import('../lib/db/permissionHolders')>()),
    userHoldsPermission: async (_org: string, userId: number, permission: string) => permission === 'fleet:manage_own' && h.hangar.has(userId),
}));

const W = await import('./fixtures/fleetLoanWorld');
const { ORG, M, L, HULL, A, HANGAR, due, isoIn, HOUR, refusalOf } = W;
const { STAFF, openOwed } = await import('./fixtures/fleetSpine');
const { cache } = await import('../lib/cache');
const loans = await import('../lib/db/fleetLoans');
const reg = await import('../lib/db/fleetRegister');
const { runFleetClock } = await import('../lib/db/sweeps/fleet');
const { fleetMemberGone } = await import('../lib/db/fleetGone');

const loanRow = (id: string) => (h.db.tables.fleet_loans as Row[]).find((l) => l.id === id) as Row;
const owedRows = (loanId: string) => h.db.tables.notifications.filter((r) => r.type === 'fleet_loan_due' && r.source_id === loanId);

/** WORKHORSE (the peer's, Loan out) lent to the owner, then past its due date, then the clock's tick: one owed row. */
async function overdueWorkhorse(): Promise<string> {
    const { loanId } = await loans.issueLoan({ organizationId: ORG, actor: A.peer, userShipId: HULL.workhorse, borrower: { kind: 'member', userId: M.owner }, dueAt: due(5) });
    loanRow(loanId).due_at = isoIn(-HOUR);
    await runFleetClock();
    expect(openOwed(h.db, loanId)).toEqual([expect.objectContaining({ user_id: M.peer, type: 'fleet_loan_due', source: 'fleet_loan', title: 'WORKHORSE is not back from its loan' })]);
    return loanId;
}

beforeEach(() => {
    W.seedLoanWorld(h.db);
    cache.clear();
    h.sent = [];
    h.hangar = new Set(HANGAR);
    h.hook = null;
});

/** Every fire-and-forget notice of the act settled (the fake database never waits on a timer). */
const settled = () => new Promise((r) => setTimeout(r, 0));

describe('the clock writes it, with the borrower told', () => {
    it('one owed row to the owner, the borrower told it is due, overdue_told claimed', async () => {
        const loanId = await overdueWorkhorse();
        expect(h.sent.filter((n) => n.type === 'fleet_loan_overdue')).toEqual([expect.objectContaining({ to: { users: [M.owner] }, kind: 'fyi', title: 'WORKHORSE is due back' })]);
        expect(loanRow(loanId).overdue_told).toBe(1);
    });
});

describe('every path that ends the loan resolves it', () => {
    it('the return', async () => {
        const loanId = await overdueWorkhorse();
        await loans.returnLoan({ organizationId: ORG, actor: A.peer, loanId, outcome: 'as_left' });
        expect(openOwed(h.db, loanId)).toEqual([]);
        expect(owedRows(loanId)[0].resolved_by).toBe(`user:${M.peer}`);
    });

    it('an extension (and the clock may owe it again once the new date passes)', async () => {
        const loanId = await overdueWorkhorse();
        await loans.extendLoan({ organizationId: ORG, actor: A.peer, loanId, dueAt: due(3) });
        expect(openOwed(h.db, loanId)).toEqual([]);
        expect(loanRow(loanId).overdue_told).toBe(0);
        loanRow(loanId).due_at = isoIn(-HOUR);
        await runFleetClock();
        expect(openOwed(h.db, loanId)).toHaveLength(1);
    });

    it('a retire (system:withdrawn), the borrower told the loan ended', async () => {
        const loanId = await overdueWorkhorse();
        await reg.retireHull({ organizationId: ORG, actor: A.peer, userShipId: HULL.workhorse, reason: 'sold', confirmName: 'WORKHORSE' });
        expect(openOwed(h.db, loanId)).toEqual([]);
        expect(owedRows(loanId)[0].resolved_by).toBe('system:withdrawn');
    });

    it('a named carried loan back as it left (It’s back)', async () => {
        const loanId = await W.carry(h.db, A.owner.id, HULL.albatross);
        await loans.nameBorrower({ organizationId: ORG, actor: A.owner, loanId, borrowerId: M.peer, dueAt: due(2) });
        loanRow(loanId).due_at = isoIn(-HOUR);
        await runFleetClock();
        expect(openOwed(h.db, loanId)).toHaveLength(1);
        await loans.returnLoan({ organizationId: ORG, actor: A.owner, loanId, outcome: 'as_left' });
        expect(openOwed(h.db, loanId)).toEqual([]);
    });

    it('a remove: the hull deleted outright with its carried loan ended first', async () => {
        // A carried loan as 039's backfill writes it: no history line, no hold (the only loan a remove can meet).
        const fresh = 77;
        h.db.tables.user_ships.push({ ...(h.db.tables.user_ships.find((r) => r.id === HULL.workhorse) as Row), id: fresh, custom_name: 'FRESH', lent_out: true, status: 'Lent' });
        h.db.tables.fleet_loans.push({
            id: 'b00c0000-0000-4000-8000-00000000fe51', organization_id: ORG, user_ship_id: fresh, source: 'unrecorded', borrower_user_id: null,
            borrower_org_id: null, borrower_guest_user_id: null, borrower_label: null, alliance_term_id: null, issued_by: null, issued_at: null,
            due_at: null, condition_out: null, handover_note: null, extended_count: 0, nudged_at: null, nudge_count: 0, overdue_told: 1,
            returned_at: null, returned_by: null, return_outcome: null, condition_back: null, created_at: isoIn(-HOUR),
        });
        const loanId = String((h.db.tables.fleet_loans as Row[]).find((l) => l.user_ship_id === fresh)?.id);
        h.db.tables.notifications.push({ id: 1, organization_id: ORG, user_id: M.peer, type: 'fleet_loan_due', title: 'x', kind: 'action', category: 'work', source: 'fleet_loan', source_id: loanId, resolved_at: null, resolved_by: null, read: false });
        expect(await reg.removeHulls(ORG, A.peer, [fresh])).toEqual([fresh]);
        expect(h.db.tables.user_ships.some((r) => r.id === fresh)).toBe(false);
        expect(openOwed(h.db, loanId)).toEqual([]);
    });
});

describe('an end that lands after the owed row’s loan was read, before the row is written', () => {
    it('the clock claims, the owner records the return, the clock owes it: the row is resolved by that return', async () => {
        const { loanId } = await loans.issueLoan({ organizationId: ORG, actor: A.peer, userShipId: HULL.workhorse, borrower: { kind: 'member', userId: M.owner }, dueAt: due(5) });
        loanRow(loanId).due_at = isoIn(-HOUR);
        h.hook = async () => { await loans.returnLoan({ organizationId: ORG, actor: A.peer, loanId, outcome: 'as_left' }); };
        await runFleetClock();
        expect(h.hook).toBeNull();
        expect(loanRow(loanId).returned_at).not.toBeNull();
        expect(owedRows(loanId)).toHaveLength(1);
        expect(openOwed(h.db, loanId)).toEqual([]);
        expect(owedRows(loanId)[0].resolved_by).toBe(`user:${M.peer}`);
    });

    it('the clock claims, the owner extends, the clock owes it: resolved (system:withdrawn), owed again once the new date passes', async () => {
        const { loanId } = await loans.issueLoan({ organizationId: ORG, actor: A.peer, userShipId: HULL.workhorse, borrower: { kind: 'member', userId: M.owner }, dueAt: due(5) });
        loanRow(loanId).due_at = isoIn(-HOUR);
        h.hook = async () => { await loans.extendLoan({ organizationId: ORG, actor: A.peer, loanId, dueAt: due(3) }); };
        await runFleetClock();
        expect(h.hook).toBeNull();
        expect(openOwed(h.db, loanId)).toEqual([]);
        expect(owedRows(loanId)[0].resolved_by).toBe('system:withdrawn');
        loanRow(loanId).due_at = isoIn(-HOUR);
        await runFleetClock();
        expect(openOwed(h.db, loanId)).toHaveLength(1);
    });

    it('the owner gone: a return between their row closing and fleet staff being owed it leaves nothing open', async () => {
        const loanId = await overdueWorkhorse();
        h.hook = async () => { await loans.returnLoan({ organizationId: ORG, actor: A.officer, loanId, outcome: 'as_left' }); };
        expect((await fleetMemberGone(ORG, M.peer)).reowed).toBe(1);
        expect(h.hook).toBeNull();
        expect(openOwed(h.db, loanId)).toEqual([]);
        expect(owedRows(loanId).find((r) => r.user_id === STAFF)?.resolved_by).toBe(`user:${A.officer.id}`);
    });
});

describe('a borrower moved to the Client role is told nothing naming the hull', () => {
    it('a nudge is refused in words, nothing written; an extension and a retire stand, untold (a live borrower is told)', async () => {
        const { loanId } = await loans.issueLoan({ organizationId: ORG, actor: A.peer, userShipId: HULL.workhorse, borrower: { kind: 'member', userId: L.borrower }, dueAt: due(5) });
        await loans.extendLoan({ organizationId: ORG, actor: A.peer, loanId, dueAt: due(4) });
        await settled();
        expect(h.sent.filter((n) => n.type === 'fleet_loan_extended')).toEqual([expect.objectContaining({ to: { users: [L.borrower] }, title: 'Your loan of WORKHORSE was extended' })]);
        (h.db.tables.users.find((u) => u.id === L.borrower) as Row).role_id = 1;
        cache.clear();
        h.sent = [];
        expect(await refusalOf(loans.nudgeLoan({ organizationId: ORG, actor: A.peer, loanId }))).toMatchObject({ code: 'BORROWER_GONE', words: 'They are no longer a member.' });
        expect(loanRow(loanId).nudged_at).toBeNull();
        await expect(loans.extendLoan({ organizationId: ORG, actor: A.peer, loanId, dueAt: due(3) })).resolves.toMatchObject({ dueAt: expect.any(String) });
        await reg.retireHull({ organizationId: ORG, actor: A.peer, userShipId: HULL.workhorse, reason: 'sold', confirmName: 'WORKHORSE' });
        await settled();
        expect(loanRow(loanId).returned_at).not.toBeNull();
        expect(h.sent.filter((n) => JSON.stringify(n.to) === JSON.stringify({ users: [L.borrower] }))).toEqual([]);
    });
});

describe('a borrower who may not open the hull is told unnamed, with their hangar as the link', () => {
    it("the owner moved to the Client role: fleet staff's extension, nudge and the clock's overdue notice name no hull", async () => {
        const { loanId } = await loans.issueLoan({ organizationId: ORG, actor: A.peer, userShipId: HULL.workhorse, borrower: { kind: 'member', userId: L.borrower }, dueAt: due(5) });
        await settled();
        h.sent = [];
        (h.db.tables.users.find((u) => u.id === M.peer) as Row).role_id = 1;
        cache.clear();
        await loans.extendLoan({ organizationId: ORG, actor: A.officer, loanId, dueAt: due(4) });
        await loans.nudgeLoan({ organizationId: ORG, actor: A.officer, loanId });
        loanRow(loanId).due_at = isoIn(-HOUR);
        await runFleetClock();
        await settled();
        const told = h.sent.filter((n) => JSON.stringify(n.to) === JSON.stringify({ users: [L.borrower] }));
        expect(told.map((n) => n.type).sort()).toEqual(['fleet_loan_extended', 'fleet_loan_nudge', 'fleet_loan_overdue']);
        for (const n of told) {
            expect(`${n.title} ${n.body}`).not.toContain('WORKHORSE');
            expect(n.link).toBe('?view=fleet&page=hangar');
        }
        expect(told.find((n) => n.type === 'fleet_loan_extended')?.title).toBe('Your loan of a ship was extended');
    });

    it("a carried loan's named borrower (no borrower to the record, no fleet:view): the extension names no hull", async () => {
        const loanId = await W.carry(h.db, M.peer, HULL.workhorse);
        await loans.nameBorrower({ organizationId: ORG, actor: A.peer, loanId, borrowerId: L.borrower, dueAt: due(2) });
        await settled();
        h.sent = [];
        await loans.extendLoan({ organizationId: ORG, actor: A.officer, loanId, dueAt: due(3) });
        await settled();
        const told = h.sent.filter((n) => JSON.stringify(n.to) === JSON.stringify({ users: [L.borrower] }));
        expect(told.map((n) => [n.type, n.title, n.link])).toEqual([['fleet_loan_extended', 'Your loan of a ship was extended', '?view=fleet&page=hangar']]);
    });

    it("a carried loan's named borrower (no fleet:view): the retire's loan-ended notice names no hull", async () => {
        const loanId = await W.carry(h.db, M.peer, HULL.workhorse);
        await loans.nameBorrower({ organizationId: ORG, actor: A.peer, loanId, borrowerId: L.borrower, dueAt: due(2) });
        await settled();
        h.sent = [];
        await reg.retireHull({ organizationId: ORG, actor: A.peer, userShipId: HULL.workhorse, reason: 'sold', confirmName: 'WORKHORSE' });
        await settled();
        const told = h.sent.filter((n) => n.type === 'fleet_loan_ended' && JSON.stringify(n.to) === JSON.stringify({ users: [L.borrower] }));
        expect(told).toHaveLength(1);
        expect(`${told[0].title} ${told[0].body}`).not.toContain('WORKHORSE');
        expect(told[0].link).toBe('?view=fleet&page=hangar');
    });

    it("a carried loan on a gone owner's hull takes no named borrower: refused in words, nothing written", async () => {
        const loanId = await W.carry(h.db, M.peer, HULL.workhorse);
        (h.db.tables.users.find((u) => u.id === M.peer) as Row).role_id = 1;
        cache.clear();
        expect(await refusalOf(loans.nameBorrower({ organizationId: ORG, actor: A.officer, loanId, borrowerId: L.borrower, dueAt: due(2) })))
            .toMatchObject({ code: 'OWNER_GONE', words: "Its owner has left, so it can't be lent." });
        expect(loanRow(loanId)).toMatchObject({ borrower_user_id: null, due_at: null });
    });

    it('the control: with its owner a member, the same notices name it and link it', async () => {
        const { loanId } = await loans.issueLoan({ organizationId: ORG, actor: A.peer, userShipId: HULL.workhorse, borrower: { kind: 'member', userId: L.borrower }, dueAt: due(5) });
        await settled();
        h.sent = [];
        await loans.extendLoan({ organizationId: ORG, actor: A.officer, loanId, dueAt: due(4) });
        await loans.nudgeLoan({ organizationId: ORG, actor: A.officer, loanId });
        await settled();
        const told = h.sent.filter((n) => JSON.stringify(n.to) === JSON.stringify({ users: [L.borrower] }));
        expect(told.map((n) => n.title).sort()).toEqual(['A reminder: WORKHORSE is due back', 'Your loan of WORKHORSE was extended']);
        expect(told.every((n) => n.link !== '?view=fleet&page=hangar')).toBe(true);
    });
});

describe('the owner gone: owed again to fleet staff', () => {
    it("their row closes (system:member_left) and fleet staff are owed it, unnamed; a second call owes nothing more", async () => {
        const loanId = await overdueWorkhorse();
        const out = await fleetMemberGone(ORG, M.peer);
        expect(out.reowed).toBe(1);
        expect(owedRows(loanId).find((r) => r.user_id === M.peer)?.resolved_by).toBe('system:member_left');
        expect(openOwed(h.db, loanId)).toEqual([expect.objectContaining({ user_id: STAFF, title: 'A ship on loan is not back' })]);
        expect(JSON.stringify(openOwed(h.db, loanId))).not.toContain('WORKHORSE');
        // The loan, its hold and the marker stand.
        expect(loanRow(loanId).returned_at).toBeNull();
        expect(h.db.tables.user_ships.find((r) => r.id === HULL.workhorse)?.lent_out).toBe(true);
        expect((await fleetMemberGone(ORG, M.peer)).reowed).toBe(0);
        expect(openOwed(h.db, loanId)).toHaveLength(1);
        // Staff record the return: the re-owed row resolves.
        await loans.returnLoan({ organizationId: ORG, actor: A.officer, loanId, outcome: 'as_left' });
        expect(openOwed(h.db, loanId)).toEqual([]);
    });

    it('an owner already gone when the loan falls due: owed to fleet staff from the start, unnamed', async () => {
        const { loanId } = await loans.issueLoan({ organizationId: ORG, actor: A.peer, userShipId: HULL.workhorse, borrower: { kind: 'member', userId: M.owner }, dueAt: due(5) });
        (h.db.tables.users.find((u) => u.id === M.peer) as Row).role_id = 1;
        cache.clear();
        loanRow(loanId).due_at = isoIn(-HOUR);
        await runFleetClock();
        expect(openOwed(h.db, loanId)).toEqual([expect.objectContaining({ user_id: STAFF, title: 'A ship on loan is not back' })]);
    });
});

// Verify fixes: staff are owed and told only what they may open (a member's Private hull is the ONE 404 to them), and an
// owner who leaves inside the clock's tell window does not keep the row.
const userRow = (id: number) => h.db.tables.users.find((u) => u.id === id) as Row;
const depart = (id: number) => { Object.assign(userRow(id), { role_id: 1, departed_at: new Date().toISOString() }); cache.clear(); };

/** HIDDEN (the peer's, Private) marked Lent out, its borrower named, then past its due date by `overdueMs`. */
async function namedPrivateLoan(overdueMs: number): Promise<string> {
    await W.carry(h.db, A.peer.id, HULL.hidden);
    const loanId = String((h.db.tables.fleet_loans as Row[]).find((l) => l.user_ship_id === HULL.hidden && l.returned_at === null)?.id);
    await loans.nameBorrower({ organizationId: ORG, actor: A.peer, loanId, borrowerId: L.borrower, dueAt: due(2) });
    loanRow(loanId).due_at = isoIn(-overdueMs);
    return loanId;
}

describe("a member's Private hull: fleet staff are never owed or told a loan they cannot open", () => {
    it('owed to the live owner; the owner gone: their row closes (system:member_left) and nobody is owed it', async () => {
        const loanId = await namedPrivateLoan(HOUR);
        await runFleetClock();
        expect(openOwed(h.db, loanId)).toEqual([expect.objectContaining({ user_id: M.peer, title: 'HIDDEN is not back from its loan' })]);
        depart(M.peer);
        expect((await fleetMemberGone(ORG, M.peer)).reowed).toBe(0);
        expect(owedRows(loanId).find((r) => r.user_id === M.peer)?.resolved_by).toBe('system:member_left');
        expect(openOwed(h.db, loanId)).toEqual([]);
        expect(owedRows(loanId).some((r) => r.user_id === STAFF)).toBe(false);
    });

    it('an owner already gone when it falls due: owed to nobody', async () => {
        const loanId = await namedPrivateLoan(HOUR);
        depart(M.peer);
        await runFleetClock();
        expect(loanRow(loanId).overdue_told).toBe(1);
        expect(owedRows(loanId)).toEqual([]);
    });

    it('day three: fleet staff are not told (the same hull at Visible: they are)', async () => {
        const loanId = await namedPrivateLoan(4 * 86_400_000);
        h.sent = [];
        await runFleetClock();
        expect(loanRow(loanId).overdue_told).toBe(2);
        expect(h.sent.filter((n) => n.type === 'fleet_loan_overdue_staff')).toEqual([]);
        // The control: the rung is the only difference.
        loanRow(loanId).overdue_told = 1;
        await reg.setClaimLevel({ organizationId: ORG, actor: A.peer, userShipId: HULL.hidden, level: 'visible' });
        h.sent = [];
        await runFleetClock();
        expect(h.sent.filter((n) => n.type === 'fleet_loan_overdue_staff')).toEqual([expect.objectContaining({ to: { permission: 'fleet:manage' }, excludeUserIds: [M.peer] })]);
    });
});

describe('the owner leaves inside the clock tell window (after its claim, before the owed write)', () => {
    it('the departure finds no row yet; the clock reads the owner again and moves the row to fleet staff', async () => {
        const { loanId } = await loans.issueLoan({ organizationId: ORG, actor: A.peer, userShipId: HULL.workhorse, borrower: { kind: 'member', userId: M.owner }, dueAt: due(5) });
        loanRow(loanId).due_at = isoIn(-HOUR);
        let reowed = -1;
        h.hook = async () => { depart(M.peer); reowed = (await fleetMemberGone(ORG, M.peer)).reowed; };
        await runFleetClock();
        expect(h.hook).toBeNull();
        expect(reowed).toBe(0);
        expect(owedRows(loanId).find((r) => r.user_id === M.peer)?.resolved_by).toBe('system:member_left');
        expect(openOwed(h.db, loanId)).toEqual([expect.objectContaining({ user_id: STAFF, title: 'A ship on loan is not back' })]);
    });

    it('on a Private hull: the owner\'s row closes and nobody is owed it', async () => {
        const loanId = await namedPrivateLoan(HOUR);
        h.hook = async () => { depart(M.peer); await fleetMemberGone(ORG, M.peer); };
        await runFleetClock();
        expect(h.hook).toBeNull();
        expect(openOwed(h.db, loanId)).toEqual([]);
        expect(owedRows(loanId).some((r) => r.user_id === STAFF)).toBe(false);
    });
});

describe('the borrower gone', () => {
    it('the loan and its owed row stand; each owner told once, of every hull of theirs that member holds', async () => {
        const loanId = await overdueWorkhorse();
        h.db.tables.user_ships.push({ ...(h.db.tables.user_ships.find((r) => r.id === HULL.workhorse) as Row), id: 78, custom_name: 'SECOND', lent_out: false, status: 'Active' });
        await loans.issueLoan({ organizationId: ORG, actor: A.peer, userShipId: 78, borrower: { kind: 'member', userId: M.owner }, dueAt: due(4) });
        h.sent = [];
        expect((await fleetMemberGone(ORG, M.owner)).ownersTold).toBe(1);
        expect(h.sent).toEqual([expect.objectContaining({ to: { users: [M.peer] }, type: 'fleet_loan_borrower_gone', title: 'The member who borrowed 2 ships left the org' })]);
        expect(loanRow(loanId).returned_at).toBeNull();
        expect(openOwed(h.db, loanId)).toEqual([expect.objectContaining({ user_id: M.peer })]);
    });
});

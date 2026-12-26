// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeFleetDb } from './fixtures/fleetDb';

// =============================================================================
// Who may lend, who may borrow, what a borrower may open, and the rung lock
// =============================================================================
// Executed through the real lib/db/fleetLoans.ts, fleetRegister.ts and fleetReads.ts.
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
const { ORG, OTHER, M, L, HULL, BERTH, A, BORROWER, HANGAR, due, refusalOf, openLoans, rpcCalls, isoIn, DAY } = W;
const { cache } = await import('../lib/cache');
const loans = await import('../lib/db/fleetLoans');
const reg = await import('../lib/db/fleetRegister');
const reads = await import('../lib/db/fleetReads');

const lend = (actor: typeof A.owner, userShipId: number, borrowerId: number, days = 5) =>
    loans.issueLoan({ organizationId: ORG, actor, userShipId, borrower: { kind: 'member', userId: borrowerId }, dueAt: due(days) });
const hull = (id: number) => h.db.tables.user_ships.find((r) => r.id === id) as Record<string, unknown>;

beforeEach(() => {
    W.seedLoanWorld(h.db);
    cache.clear();
    h.notified = [];
    h.hangar = new Set(HANGAR);
});

describe('who may lend: only Loan out, or an org-owned hull', () => {
    it('the owner lends their Loan out hull; fleet staff lend an org-owned one; the condition out is the hull’s, read on the server', async () => {
        hull(HULL.workhorse).condition = 'needs_work';
        const { loanId } = await lend(A.peer, HULL.workhorse, M.owner);
        const loan = h.db.tables.fleet_loans.find((l) => l.id === loanId);
        expect(loan).toMatchObject({ source: 'issued', borrower_user_id: M.owner, issued_by: M.peer, condition_out: 'needs_work', returned_at: null });
        await lend(A.officer, HULL.apollo, M.peer);
        expect(openLoans(h.db)).toHaveLength(2);
    });

    it('a Visible, Pledge or Private hull is refused in words, its owner included; nothing is written', async () => {
        for (const id of [HULL.albatross, HULL.mercy, HULL.ghost]) {
            expect(await refusalOf(lend(A.owner, id, M.peer))).toMatchObject({ code: 'NOT_LOANABLE', status: 409, words: 'Only ships at Loan out can be lent. Its owner can change that.' });
        }
        // Staff on a member's Visible hull: the same words (only its owner can raise the rung).
        expect((await refusalOf(lend(A.officer, HULL.albatross, M.peer))).code).toBe('NOT_LOANABLE');
        expect(openLoans(h.db)).toHaveLength(0);
        expect(rpcCalls(h.db)).toBe(0);
    });

    it('fleet staff lend a member’s Loan out hull on its standing consent, and the owner is told; nobody else may', async () => {
        await lend(A.officer, HULL.workhorse, M.owner);
        expect(h.notified).toEqual(expect.arrayContaining([
            expect.objectContaining({ to: { users: [M.peer] }, type: 'fleet_hull_changed', title: 'Fleet staff lent WORKHORSE' }),
            expect.objectContaining({ to: { users: [M.owner] }, type: 'fleet_loan_out' }),
        ]));
        // Another member lends neither someone else's Loan out hull nor an org-owned one.
        h.db.tables.fleet_loans = []; h.db.tables.fleet_bookings = []; hull(HULL.workhorse).lent_out = false;
        expect((await refusalOf(lend(A.owner, HULL.workhorse, M.peer))).kind).toBe('security');
        expect((await refusalOf(lend(A.peer, HULL.apollo, M.owner))).kind).toBe('security');
    });

    it('the owner lending their own hull is not told of their own act', async () => {
        await lend(A.peer, HULL.workhorse, M.owner);
        expect(h.notified.filter((n) => n.type === 'fleet_hull_changed')).toHaveLength(0);
    });

    it('a gone owner’s hull (moved to the Client role) is never lent, by fleet staff either: refused in words, nothing written or told', async () => {
        hull(HULL.clientShip).claim_level = 'loanable';
        expect(await refusalOf(lend(A.officer, HULL.clientShip, L.borrower))).toMatchObject({ code: 'OWNER_GONE', status: 409, words: "Its owner has left, so it can't be lent." });
        expect(rpcCalls(h.db)).toBe(0);
        expect(h.notified).toEqual([]);
    });

    it('a private hull that is not yours, or another org’s hull, is the ONE "Ship not found."', async () => {
        expect(await refusalOf(lend(A.officer, HULL.hidden, M.owner))).toMatchObject({ kind: 'security', words: 'Ship not found.' });
        expect(await refusalOf(lend(A.officer, HULL.foreign, M.owner))).toMatchObject({ kind: 'security', words: 'Ship not found.' });
        expect(rpcCalls(h.db)).toBe(0);
    });
});

describe('who may borrow', () => {
    it('a Client is refused by the system Client ROLE ID, even when the role keeps a hangar', async () => {
        expect(HANGAR.has(M.client)).toBe(true);
        expect(await refusalOf(lend(A.peer, HULL.workhorse, M.client))).toMatchObject({ code: 'BORROWER_CLIENT', status: 403, words: "Clients can't borrow ships." });
        expect(openLoans(h.db)).toHaveLength(0);
    });

    it('a member whose role keeps no hangar is refused; one who left, or was deleted, is refused', async () => {
        expect((await refusalOf(lend(A.peer, HULL.workhorse, L.noHangar))).code).toBe('BORROWER_NO_HANGAR');
        expect((await refusalOf(lend(A.peer, HULL.workhorse, L.departed))).code).toBe('BORROWER_GONE');
        expect((await refusalOf(lend(A.peer, HULL.workhorse, M.gone))).code).toBe('BORROWER_GONE');
        expect((await refusalOf(lend(A.peer, HULL.workhorse, M.peer))).code).toBe('BORROWER_IS_OWNER');
        expect(openLoans(h.db)).toHaveLength(0);
    });

    it('someone suspended from borrowing is refused with the end date only; another privilege, or a lifted one, is not', async () => {
        const end = '2099-11-05T12:00:00.000Z';
        h.db.tables.member_suspensions.push({ id: 's1', organization_id: ORG, user_id: L.suspended, privilege: 'hull_loan', starts_at: isoIn(-DAY), ends_at: end, lifted_at: null });
        const r = await refusalOf(lend(A.peer, HULL.workhorse, L.suspended));
        expect(r).toMatchObject({ code: 'BORROWER_SUSPENDED', status: 403, words: "They can't borrow ships until 5 November 2099." });
        h.db.tables.member_suspensions = [
            { id: 's2', organization_id: ORG, user_id: L.suspended, privilege: 'kit', starts_at: isoIn(-DAY), ends_at: end, lifted_at: null },
            { id: 's3', organization_id: ORG, user_id: L.suspended, privilege: 'hull_loan', starts_at: isoIn(-DAY), ends_at: end, lifted_at: isoIn(-1000) },
        ];
        await expect(lend(A.peer, HULL.workhorse, L.suspended)).resolves.toMatchObject({ loanId: expect.any(String) });
    });

    it('another org’s member is a SecurityDenial, nothing written', async () => {
        expect(await refusalOf(lend(A.peer, HULL.workhorse, M.other))).toMatchObject({ kind: 'security', words: 'Member not found.' });
        expect(rpcCalls(h.db)).toBe(0);
    });
});

describe('what a borrower may open', () => {
    it('the borrower opens the hull while the loan is open; returned, they get the ONE 404', async () => {
        expect(await reads.readHullRecord(ORG, BORROWER, HULL.workhorse, null)).toBeNull();
        const { loanId } = await lend(A.peer, HULL.workhorse, L.borrower);
        const record = await reads.readHullRecord(ORG, BORROWER, HULL.workhorse, null);
        expect(record?.hull.id).toBe(HULL.workhorse);
        expect(record?.loan).toMatchObject({ status: 'ok', loan: { id: loanId, borrowerId: L.borrower, state: 'out' } });
        // Never claim, notes, berth, retire, bookings or any loan act.
        expect(record?.can).toMatchObject({ setClaim: false, edit: false, reportOrMove: false, retire: false, book: false, lend: false, returnLoan: false, extendLoan: false, nudgeLoan: false });
        await loans.returnLoan({ organizationId: ORG, actor: A.peer, loanId, outcome: 'as_left' });
        expect(await reads.readHullRecord(ORG, BORROWER, HULL.workhorse, null)).toBeNull();
    });

    it('a loan reads "On loan" to a fleet viewer who is not its owner, borrower or staff', async () => {
        await lend(A.peer, HULL.workhorse, L.borrower);
        expect((await reads.readHullRecord(ORG, A.owner, HULL.workhorse, null))?.loan).toEqual({ status: 'ok', loan: { onLoan: true } });
        expect((await reads.readHullRecord(ORG, A.officer, HULL.workhorse, null))?.loan).toMatchObject({ status: 'ok', loan: { borrowerId: L.borrower } });
    });

    it('the loan’s hold is never a booking of the record or My hangar: no viewer reads its window or its lender there', async () => {
        await lend(A.peer, HULL.workhorse, L.borrower);
        expect(W.loanHolds(h.db)).toHaveLength(1);
        // A plain fleet viewer (the loan block says only "On loan"), the owner, staff and the borrower alike.
        for (const viewer of [A.owner, A.peer, A.officer, BORROWER]) {
            expect((await reads.readHullRecord(ORG, viewer, HULL.workhorse, null))?.committed).toEqual({ status: 'ok', rows: [] });
        }
        expect((await reads.readHangar(ORG, A.peer)).ahead).toEqual({ status: 'ok', rows: [] });
    });

    it('a Private hull stays withheld from its borrower, and a Client borrower is no borrower', async () => {
        await lend(A.peer, HULL.workhorse, L.borrower);
        hull(HULL.workhorse).claim_level = 'private';
        expect(await reads.readHullRecord(ORG, BORROWER, HULL.workhorse, null)).toBeNull();
        const hangar = await reads.readHangar(ORG, BORROWER);
        expect(hangar.lentToYou).toEqual({ status: 'ok', rows: [] });
        hull(HULL.workhorse).claim_level = 'loanable';
        expect((await reads.readHangar(ORG, BORROWER)).lentToYou).toMatchObject({ status: 'ok', rows: [{ hull: { id: HULL.workhorse } }] });
        // The same loan's borrower moved to the Client role: by the role id, nothing opens.
        (h.db.tables.users.find((u) => u.id === L.borrower) as Record<string, unknown>).role_id = 1;
        cache.clear();
        expect(await reads.readHullRecord(ORG, BORROWER, HULL.workhorse, null)).toBeNull();
    });
});

describe('a carried loan’s named borrower', () => {
    it('is no borrower: the record is the ONE 404 and nothing is lent to them', async () => {
        await W.carry(h.db, A.peer.id, HULL.workhorse);
        const loanId = String(openLoans(h.db)[0].id);
        await loans.nameBorrower({ organizationId: ORG, actor: A.peer, loanId, borrowerId: L.borrower, dueAt: due(2) });
        expect(openLoans(h.db)[0]).toMatchObject({ source: 'unrecorded', borrower_user_id: L.borrower, returned_at: null });
        expect(await reads.readHullRecord(ORG, BORROWER, HULL.workhorse, null)).toBeNull();
        expect((await reads.readHangar(ORG, BORROWER)).lentToYou).toEqual({ status: 'ok', rows: [] });
    });
});

describe('the rung lock', () => {
    it('the owner may not lower a hull below Loan out under an issued loan; once it is back, they may', async () => {
        const { loanId } = await lend(A.peer, HULL.workhorse, M.owner);
        expect(await refusalOf(reg.setClaimLevel({ organizationId: ORG, actor: A.peer, userShipId: HULL.workhorse, level: 'visible' })))
            .toMatchObject({ code: 'RUNG_ON_LOAN', status: 409, words: 'Record the return first.' });
        expect(hull(HULL.workhorse).claim_level).toBe('loanable');
        await loans.returnLoan({ organizationId: ORG, actor: A.peer, loanId, outcome: 'as_left' });
        await expect(reg.setClaimLevel({ organizationId: ORG, actor: A.peer, userShipId: HULL.workhorse, level: 'visible' })).resolves.toEqual({ claimLevel: 'visible' });
    });

    it('a carried (unrecorded) loan does not lock the rung', async () => {
        await W.carry(h.db, A.owner.id, HULL.albatross);
        expect(openLoans(h.db)[0]).toMatchObject({ source: 'unrecorded' });
        await expect(reg.setClaimLevel({ organizationId: ORG, actor: A.owner, userShipId: HULL.albatross, level: 'private' })).resolves.toEqual({ claimLevel: 'private' });
    });

    it('Change claim level is not offered under an issued loan (the record and the hangar row), nor at Loan out with the loan unread; a carried loan or the return offers it', async () => {
        const claimOn = async (actor: typeof A.owner, id: number) => {
            const hangar = await reads.readHangar(ORG, actor);
            return {
                record: (await reads.readHullRecord(ORG, actor, id, null))?.can.setClaim,
                row: hangar.hulls.status === 'ok' ? hangar.hulls.can?.[String(id)]?.setClaim : undefined,
            };
        };
        const { loanId } = await lend(A.peer, HULL.workhorse, M.owner);
        expect(await claimOn(A.peer, HULL.workhorse)).toEqual({ record: false, row: false });
        await loans.returnLoan({ organizationId: ORG, actor: A.peer, loanId, outcome: 'as_left' });
        expect(await claimOn(A.peer, HULL.workhorse)).toEqual({ record: true, row: true });
        // The loans unread: a hull at Loan out offers no claim change (an issued loan may hold it there).
        h.db.failNext.push({ table: 'fleet_loans', verb: 'select' });
        expect((await reads.readHullRecord(ORG, A.peer, HULL.workhorse, null))?.can).toMatchObject({ setClaim: false, lend: false });
        h.db.failNext.push({ table: 'fleet_loans', verb: 'select' });
        const hangar = await reads.readHangar(ORG, A.peer);
        expect(hangar.outOnLoan).toEqual({ status: 'unavailable' });
        expect(hangar.hulls.status === 'ok' && hangar.hulls.can?.[String(HULL.workhorse)]?.setClaim).toBe(false);
        // A carried loan locks nothing, so the control stays.
        await W.carry(h.db, A.owner.id, HULL.albatross);
        expect(await claimOn(A.owner, HULL.albatross)).toEqual({ record: true, row: true });
    });
});

describe('org scope: every id from the wire is asserted in this org', () => {
    it('another org’s loan, borrower and berth are SecurityDenials and nothing is written', async () => {
        const { loanId } = await lend(A.peer, HULL.workhorse, M.owner);
        const before = rpcCalls(h.db);
        const otherActor = { ...A.other };
        expect((await refusalOf(loans.returnLoan({ organizationId: OTHER, actor: otherActor, loanId, outcome: 'as_left' }))).kind).toBe('security');
        expect((await refusalOf(loans.extendLoan({ organizationId: OTHER, actor: otherActor, loanId, dueAt: due(6) }))).kind).toBe('security');
        expect((await refusalOf(loans.nudgeLoan({ organizationId: OTHER, actor: otherActor, loanId }))).kind).toBe('security');
        expect((await refusalOf(loans.returnLoan({ organizationId: ORG, actor: A.peer, loanId, outcome: 'as_left', berthId: BERTH.theirs }))).kind).toBe('security');
        expect((await refusalOf(loans.returnLoan({ organizationId: ORG, actor: A.peer, loanId: "x' OR 1=1", outcome: 'as_left' }))).kind).toBe('security');
        expect(rpcCalls(h.db)).toBe(before);
        expect(openLoans(h.db)).toHaveLength(1);
    });

    it('every loan writer and reader fails closed on a missing org', async () => {
        const none = undefined as unknown as string;
        await expect(loans.issueLoan({ organizationId: none, actor: A.owner, userShipId: 1, borrower: { kind: 'member', userId: 8 }, dueAt: due(1) })).rejects.toThrow(/organizationId is required/);
        await expect(loans.returnLoan({ organizationId: none, actor: A.owner, loanId: 'x', outcome: 'as_left' })).rejects.toThrow(/organizationId is required/);
        await expect(loans.assertLoanInOrg(none, A.owner, 'x')).rejects.toThrow(/organizationId is required/);
        await expect(loans.assertBorrowerInOrg(none, 1, 8)).rejects.toThrow(/organizationId is required/);
        await expect(reads.readLoans(none, A.officer)).rejects.toThrow(/organizationId is required/);
    });
});

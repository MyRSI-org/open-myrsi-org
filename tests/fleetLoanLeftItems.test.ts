// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeFleetDb } from './fixtures/fleetDb';

// =============================================================================
// (a) a "needs work" return of a hull destroyed mid-loan with its claim open is refused in words, never a raw 23514;
// lent_out is never set without a loan nor cleared with one open; (c) a hard delete of a hull ends its open loan first
// (removeHulls, the one hard-delete path of user_ships
//       path hard-deletes a member row: deleteUser is soft and an org's delete cascades); (d) the database admits any due date
//       ahead, so DUE_RANGE is the server's. And the return's outcomes: needs work writes the repair record; did not come back
//       opens the claim.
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
const { ORG, M, HULL, A, HANGAR, due, refusalOf, openLoans, rpcCalls, isoIn, DAY } = W;
const { cache } = await import('../lib/cache');
const loans = await import('../lib/db/fleetLoans');
const reg = await import('../lib/db/fleetRegister');
const { supabase } = await import('../lib/supabaseServer.js');

const hull = (id: number) => h.db.tables.user_ships.find((r) => r.id === id) as Record<string, unknown>;
const lendWorkhorse = () => loans.issueLoan({ organizationId: ORG, actor: A.peer, userShipId: HULL.workhorse, borrower: { kind: 'member', userId: M.owner }, dueAt: due(4) });

beforeEach(() => {
    W.seedLoanWorld(h.db);
    cache.clear();
    h.notified = [];
    h.hangar = new Set(HANGAR);
});

describe('(a) a hull destroyed mid-loan', () => {
    it('cannot come back "needing work": refused in words before fleet_end_loan, the loan still open', async () => {
        const { loanId } = await lendWorkhorse();
        Object.assign(hull(HULL.workhorse), { condition: 'destroyed', insurance_opened_at: isoIn(-DAY), status: 'Lent' });
        const ends = rpcCalls(h.db, 'fleet_end_loan');
        expect(await refusalOf(loans.returnLoan({ organizationId: ORG, actor: A.peer, loanId, outcome: 'needs_work' })))
            .toMatchObject({ code: 'HULL_DESTROYED', status: 409, words: 'It was destroyed.' });
        expect(rpcCalls(h.db, 'fleet_end_loan')).toBe(ends);
        expect(openLoans(h.db)).toHaveLength(1);
        // As it left (still destroyed, the claim kept) is fine.
        await loans.returnLoan({ organizationId: ORG, actor: A.peer, loanId, outcome: 'as_left' });
        expect(hull(HULL.workhorse)).toMatchObject({ condition: 'destroyed', lent_out: false });
        expect(hull(HULL.workhorse).insurance_opened_at).not.toBeNull();
    });
});

describe('(b) the marker and the backfilled carried loans', () => {
    it('a backfilled hull’s carried loan ends with It’s back (the return, as it left), the marker with it; never one without the other', async () => {
        Object.assign(hull(HULL.albatross), { lent_out: true, status: 'Lent' });
        h.db.tables.fleet_loans.push({
            id: 'babe0000-0000-4000-8000-000000000001', organization_id: ORG, user_ship_id: HULL.albatross, source: 'unrecorded', borrower_user_id: null,
            borrower_org_id: null, borrower_guest_user_id: null, borrower_label: null, alliance_term_id: null, issued_by: null, issued_at: null, due_at: null,
            condition_out: null, handover_note: null, extended_count: 0, nudged_at: null, nudge_count: 0, overdue_told: 0, returned_at: null, returned_by: null,
            return_outcome: null, condition_back: null, created_at: isoIn(-DAY),
        });
        // The marker is no switch, either way; the carried loan stands.
        expect((await refusalOf(reg.setMarkers({ organizationId: ORG, actor: A.owner, userShipId: HULL.albatross, lentOut: false }))).code).toBe('LEND_FROM_RECORD');
        expect(openLoans(h.db)).toHaveLength(1);
        await loans.returnLoan({ organizationId: ORG, actor: A.owner, loanId: 'babe0000-0000-4000-8000-000000000001', outcome: 'as_left' });
        expect(openLoans(h.db)).toHaveLength(0);
        expect(hull(HULL.albatross).lent_out).toBe(false);
        // The writer never writes the flag itself while a loan function can.
        expect(h.db.writes('user_ships').filter((c) => c.patch && 'lent_out' in c.patch)).toHaveLength(0);
    });
});

describe('(c) a hard delete of a hull ends its open loan first', () => {
    it('removeHulls ends the carried loan before the delete', async () => {
        h.db.tables.fleet_loans.push({
            id: 'babe0000-0000-4000-8000-000000000002', organization_id: ORG, user_ship_id: HULL.mercy, source: 'unrecorded', borrower_user_id: null,
            borrower_org_id: null, borrower_guest_user_id: null, borrower_label: null, alliance_term_id: null, issued_by: null, issued_at: null, due_at: null,
            condition_out: null, handover_note: null, extended_count: 0, nudged_at: null, nudge_count: 0, overdue_told: 0, returned_at: null, returned_by: null,
            return_outcome: null, condition_back: null, created_at: isoIn(-DAY),
        });
        Object.assign(hull(HULL.mercy), { lent_out: true, status: 'Lent' });
        await reg.removeHulls(ORG, A.owner, [HULL.mercy]);
        const endAt = h.db.calls.findIndex((c) => c.table === 'rpc:fleet_end_loan');
        const deleteAt = h.db.calls.findIndex((c) => c.table === 'user_ships' && c.verb === 'delete');
        expect(endAt).toBeGreaterThan(-1);
        expect(endAt).toBeLessThan(deleteAt);
        expect(h.db.tables.fleet_loans[0]).toMatchObject({ return_outcome: 'retired' });
        expect(h.db.tables.user_ships.some((s) => s.id === HULL.mercy)).toBe(false);
    });

    it('a loan that cannot be ended refuses the delete, nothing deleted', async () => {
        h.db.tables.fleet_loans.push({
            id: 'babe0000-0000-4000-8000-000000000003', organization_id: ORG, user_ship_id: HULL.mercy, source: 'unrecorded', borrower_user_id: null,
            borrower_org_id: null, borrower_guest_user_id: null, borrower_label: null, alliance_term_id: null, issued_by: null, issued_at: null, due_at: null,
            condition_out: null, handover_note: null, extended_count: 0, nudged_at: null, nudge_count: 0, overdue_told: 0, returned_at: null, returned_by: null,
            return_outcome: null, condition_back: null, created_at: isoIn(-DAY),
        });
        // fleet_end_loan refuses (its actor is no longer a member of the org: `not_in_org`).
        h.db.tables.users = h.db.tables.users.filter((u) => u.id !== M.owner);
        await expect(reg.removeHulls(ORG, A.owner, [HULL.mercy])).rejects.toThrow("The ship's loan could not be ended, so nothing changed. Try again.");
        expect(h.db.tables.user_ships.some((s) => s.id === HULL.mercy)).toBe(true);
    });
});

describe('(d) the due date is the server’s to bound', () => {
    it('lend and extend refuse a date past 30 days in words, though the database would admit it', async () => {
        expect(await refusalOf(loans.issueLoan({ organizationId: ORG, actor: A.peer, userShipId: HULL.workhorse, borrower: { kind: 'member', userId: M.owner }, dueAt: due(31) })))
            .toMatchObject({ code: 'DUE_RANGE', status: 400, words: 'Pick a due date within 30 days.' });
        const { loanId } = await lendWorkhorse();
        const fnCalls = rpcCalls(h.db);
        expect((await refusalOf(loans.extendLoan({ organizationId: ORG, actor: A.peer, loanId, dueAt: due(45) }))).code).toBe('DUE_RANGE');
        expect((await refusalOf(loans.extendLoan({ organizationId: ORG, actor: A.peer, loanId, dueAt: isoIn(-DAY) }))).code).toBe('DUE_RANGE');
        expect((await refusalOf(loans.extendLoan({ organizationId: ORG, actor: A.peer, loanId, dueAt: 'soon' }))).code).toBe('DUE_RANGE');
        expect(rpcCalls(h.db)).toBe(fnCalls);
        // The function itself (as 039) takes 45 days: the bound lives only in the server.
        const { error } = await (supabase as unknown as { rpc: (fn: string, a: Record<string, unknown>) => Promise<{ error: unknown }> })
            .rpc('fleet_extend_loan', { p_org: ORG, p_loan: loanId, p_due_at: due(45), p_borrower: null, p_actor: M.peer });
        expect(error).toBeNull();
    });
});

describe('the return’s outcomes', () => {
    it('needs work: the condition, and a repair record naming the borrower with the note as its report, owed to fleet staff', async () => {
        const { loanId } = await lendWorkhorse();
        const out = await loans.returnLoan({ organizationId: ORG, actor: A.peer, loanId, outcome: 'needs_work', note: 'Left wing scorched' });
        expect(out).toEqual({ outcome: 'needs_work', repairRaised: true, claimOpened: false });
        expect(hull(HULL.workhorse)).toMatchObject({ condition: 'needs_work', status: 'Damaged', lent_out: false });
        expect(h.db.tables.fleet_repairs).toEqual([expect.objectContaining({ state: 'open', loan_id: loanId, names_user_id: M.owner, raised_by: M.peer, report: 'Left wing scorched' })]);
        // The return now owes through the raise's own writer (tests/fleetRepairNoticePairs.test.ts holds its resolve paths).
        expect(h.notified.filter((n) => n.kind === 'action')).toEqual([expect.objectContaining({ type: 'fleet_repair', to: { permission: 'fleet:manage' }, excludeUserIds: [M.peer] })]);
    });

    it('did not come back: Destroyed, and the claim opened on the org’s timer (or none)', async () => {
        h.db.tables.settings.push({ organization_id: ORG, key: 'fleetConfig', value: { claimDays: 14 } });
        const { loanId } = await lendWorkhorse();
        const out = await loans.returnLoan({ organizationId: ORG, actor: A.peer, loanId, outcome: 'did_not' });
        expect(out).toMatchObject({ outcome: 'did_not', claimOpened: true });
        const s = hull(HULL.workhorse);
        expect(s).toMatchObject({ condition: 'destroyed', status: 'Damaged' });
        expect(Date.parse(String(s.insurance_due_at)) - Date.parse(String(s.insurance_opened_at))).toBe(14 * DAY);
        expect(h.db.tables.fleet_hull_events.some((e) => e.kind === 'insurance' && e.to_label === 'Claim open')).toBe(true);
        h.db.tables.settings = [];
        const second = await loans.issueLoan({ organizationId: ORG, actor: A.officer, userShipId: HULL.apollo, borrower: { kind: 'member', userId: M.peer }, dueAt: due(2) });
        await loans.returnLoan({ organizationId: ORG, actor: A.officer, loanId: second.loanId, outcome: 'did_not' });
        expect(hull(HULL.apollo)).toMatchObject({ condition: 'destroyed', insurance_due_at: null });
        expect(hull(HULL.apollo).insurance_opened_at).not.toBeNull();
    });

    it('did not come back with the claim write failing: the return stands (claimOpened false), and Destroyed again opens the claim', async () => {
        const { loanId } = await lendWorkhorse();
        h.db.failNext.push({ table: 'user_ships', verb: 'update' });
        const out = await loans.returnLoan({ organizationId: ORG, actor: A.peer, loanId, outcome: 'did_not' });
        expect(out).toMatchObject({ outcome: 'did_not', claimOpened: false });
        expect(openLoans(h.db)).toHaveLength(0);
        expect(hull(HULL.workhorse).condition).toBe('destroyed');
        expect(hull(HULL.workhorse).insurance_opened_at ?? null).toBeNull();
        await reg.setCondition({ organizationId: ORG, actor: A.peer, userShipId: HULL.workhorse, condition: 'destroyed' });
        expect(hull(HULL.workhorse).insurance_opened_at).not.toBeNull();
        expect(h.db.tables.fleet_hull_events.filter((e) => e.kind === 'insurance' && e.to_label === 'Claim open')).toHaveLength(1);
        await reg.setCondition({ organizationId: ORG, actor: A.peer, userShipId: HULL.workhorse, condition: 'destroyed' });
        expect(h.db.tables.fleet_hull_events.filter((e) => e.kind === 'insurance' && e.to_label === 'Claim open')).toHaveLength(1);
    });

    it('a return names no outcome it does not know, and "retired" is the retire’s alone', async () => {
        const { loanId } = await lendWorkhorse();
        for (const outcome of ['retired', 'lost', undefined]) {
            expect((await refusalOf(loans.returnLoan({ organizationId: ORG, actor: A.peer, loanId, outcome })))).toMatchObject({ code: 'RETURN_OUTCOME', status: 400 });
        }
        expect(openLoans(h.db)).toHaveLength(1);
    });

    it('the borrower may not return, extend or nudge it; a fleet officer may', async () => {
        const { loanId } = await lendWorkhorse();
        expect((await refusalOf(loans.returnLoan({ organizationId: ORG, actor: A.owner, loanId, outcome: 'as_left' }))).kind).toBe('security');
        expect((await refusalOf(loans.extendLoan({ organizationId: ORG, actor: A.owner, loanId, dueAt: due(6) }))).kind).toBe('security');
        await loans.nudgeLoan({ organizationId: ORG, actor: A.officer, loanId });
        expect((await refusalOf(loans.nudgeLoan({ organizationId: ORG, actor: A.peer, loanId }))).code).toBe('NUDGED_TODAY');
        expect(h.notified.filter((n) => n.type === 'fleet_loan_nudge')).toHaveLength(1);
        await loans.returnLoan({ organizationId: ORG, actor: A.officer, loanId, outcome: 'as_left' });
        expect(h.notified).toEqual(expect.arrayContaining([expect.objectContaining({ to: { users: [M.peer] }, title: 'Fleet staff recorded WORKHORSE back' })]));
    });
});

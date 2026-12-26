// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeFleetDb, Row } from './fixtures/fleetDb';
import type { SpineInput } from './fixtures/fleetSpine';

// =============================================================================
// The owed `fleet_repair` row and every path that resolves it. A repair nobody has is owed to fleet staff (action, work,
// bell), the raiser left out, on a hull staff may open; the REAL writers end it: taken, assigned, closed, withdrawn, the
// hull retired or removed; a gone assignee's job is owed again.
// =============================================================================

const h = vi.hoisted(() => ({
    db: null as unknown as FakeFleetDb,
    sent: [] as SpineInput[],
    hangar: new Set<number>(),
    /** Runs once, just before the next owed fleet_repair row is written (after the repair itself). */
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
            if (h.hook && input.type === 'fleet_repair') { const run = h.hook; h.hook = null; await run(); }
            return spine.notify(input);
        },
    };
});
vi.mock('../lib/db/opPhase.js', () => ({ memberSeesOperation: async () => true }));
vi.mock('../lib/db/permissionHolders.js', async (orig) => ({
    ...(await orig<typeof import('../lib/db/permissionHolders')>()),
    userHoldsPermission: async (_org: string, userId: number, permission: string) => (permission === 'fleet:manage_own' || permission === 'fleet:view') && h.hangar.has(userId),
}));

const W = await import('./fixtures/fleetLoanWorld');
const { ORG, M, HULL, A, HANGAR, due, isoIn, HOUR } = W;
const { STAFF, openOwed } = await import('./fixtures/fleetSpine');
const { cache } = await import('../lib/cache');
const repairs = await import('../lib/db/fleetRepairs');
const loans = await import('../lib/db/fleetLoans');
const reg = await import('../lib/db/fleetRegister');
const { fleetMemberGone } = await import('../lib/db/fleetGone');

const repairRow = (id: string) => (h.db.tables.fleet_repairs as Row[]).find((r) => r.id === id) as Row;
const owedRows = (repairId: string) => h.db.tables.notifications.filter((r) => r.type === 'fleet_repair' && r.source_id === repairId);
const hull = (id: number) => h.db.tables.user_ships.find((r) => r.id === id) as Row;

/** The owner reports damage on their Visible ALBATROSS: one owed row to fleet staff, the raiser left out, unnamed. */
async function raised(actor = A.owner, userShipId: number = HULL.albatross): Promise<string> {
    const { repairId } = await repairs.raiseRepair({ organizationId: ORG, actor, userShipId, report: 'Hull breach aft.' });
    expect(openOwed(h.db, repairId)).toHaveLength(1);
    return repairId;
}

beforeEach(() => {
    W.seedLoanWorld(h.db);
    cache.clear();
    h.sent = [];
    h.hangar = new Set(HANGAR);
    h.hook = null;
});

describe('the raise writes it', () => {
    it('action, work, bell, to fleet:manage, the raiser left out; a member’s hull unnamed, an org-owned one named', async () => {
        const repairId = await raised();
        expect(h.sent.filter((n) => n.type === 'fleet_repair')).toEqual([expect.objectContaining({
            to: { permission: 'fleet:manage' }, kind: 'action', category: 'work', push: false, source: 'fleet_repair', sourceId: repairId,
            excludeUserIds: [M.owner], title: 'A ship needs a repair',
        })]);
        expect(openOwed(h.db, repairId)).toEqual([expect.objectContaining({ user_id: STAFF })]);
        await repairs.raiseRepair({ organizationId: ORG, actor: A.officer, userShipId: HULL.apollo, report: 'Shields out.' });
        expect(h.sent.filter((n) => n.type === 'fleet_repair').at(-1)).toMatchObject({ title: 'APOLLO needs a repair', excludeUserIds: [M.officer] });
    });

    it('a member’s Private hull owes it to nobody (staff could never open it)', async () => {
        const { repairId } = await repairs.raiseRepair({ organizationId: ORG, actor: A.owner, userShipId: HULL.ghost, report: 'Scuffed.' });
        expect(owedRows(repairId)).toEqual([]);
    });

    it('’s "needs work" return now owes through the same raise, the one recording it left out', async () => {
        const { loanId } = await loans.issueLoan({ organizationId: ORG, actor: A.peer, userShipId: HULL.workhorse, borrower: { kind: 'member', userId: M.owner }, dueAt: due(5) });
        const out = await loans.returnLoan({ organizationId: ORG, actor: A.peer, loanId, outcome: 'needs_work', note: 'Came back with a cracked canopy.' });
        expect(out.repairRaised).toBe(true);
        const repair = (h.db.tables.fleet_repairs as Row[])[0];
        expect(repair).toMatchObject({ state: 'open', names_user_id: M.owner, loan_id: loanId, report: 'Came back with a cracked canopy.' });
        expect(openOwed(h.db, String(repair.id))).toEqual([expect.objectContaining({ user_id: STAFF, type: 'fleet_repair' })]);
        expect(h.sent.find((n) => n.type === 'fleet_repair')).toMatchObject({ excludeUserIds: [M.peer] });
    });
});

describe('every path that gives it someone or ends it resolves it', () => {
    it('taken', async () => {
        const repairId = await raised();
        await repairs.takeRepair({ organizationId: ORG, actor: A.officer, repairId });
        expect(openOwed(h.db, repairId)).toEqual([]);
        expect(owedRows(repairId)[0].resolved_by).toBe(`user:${M.officer}`);
    });

    it('assigned (and the assignee told, never the one who assigned it)', async () => {
        const repairId = await raised();
        await repairs.assignRepair({ organizationId: ORG, actor: A.officer, repairId, assigneeId: M.officer });
        expect(openOwed(h.db, repairId)).toEqual([]);
        expect(owedRows(repairId)[0].resolved_by).toBe(`user:${M.officer}`);
        expect(h.sent.filter((n) => n.type === 'fleet_repair_assigned')).toEqual([]);
    });

    it('closed (a row a race left open is closed with it)', async () => {
        const repairId = await raised();
        await repairs.takeRepair({ organizationId: ORG, actor: A.owner, repairId });
        h.db.tables.notifications.push({ id: 1, organization_id: ORG, user_id: STAFF, type: 'fleet_repair', title: 'x', kind: 'action', category: 'work', source: 'fleet_repair', source_id: repairId, resolved_at: null, resolved_by: null, read: false });
        await repairs.closeRepair({ organizationId: ORG, actor: A.owner, repairId, expectedVersion: 1 });
        expect(openOwed(h.db, repairId)).toEqual([]);
    });

    it('withdrawn', async () => {
        const repairId = await raised();
        await repairs.withdrawRepair({ organizationId: ORG, actor: A.owner, repairId });
        expect(openOwed(h.db, repairId)).toEqual([]);
        expect(owedRows(repairId)[0].resolved_by).toBe(`user:${M.owner}`);
    });

    it('the hull retired: the job withdrawn first (system:withdrawn)', async () => {
        const repairId = await raised();
        await reg.retireHull({ organizationId: ORG, actor: A.owner, userShipId: HULL.albatross, reason: 'sold', confirmName: 'ALBATROSS' });
        expect(repairRow(repairId)).toMatchObject({ state: 'withdrawn', closed_by: M.owner });
        expect(openOwed(h.db, repairId)).toEqual([]);
        expect(owedRows(repairId)[0].resolved_by).toBe('system:withdrawn');
    });

    it('a retire whose repair cannot be withdrawn changes nothing (fail closed)', async () => {
        const repairId = await raised();
        h.db.failNext.push({ table: 'fleet_repairs', verb: 'update' });
        await expect(reg.retireHull({ organizationId: ORG, actor: A.owner, userShipId: HULL.albatross, reason: 'sold', confirmName: 'ALBATROSS' })).rejects.toThrow("The ship's repair could not be withdrawn, so nothing changed. Try again.");
        expect(hull(HULL.albatross).archived_at).toBeNull();
        expect(openOwed(h.db, repairId)).toHaveLength(1);
    });

    it('the hull removed (its hard delete): the job withdrawn first', async () => {
        // A repair whose history line never landed (the only way a hull with a job reaches remove's no-history rule).
        const repairId = 'b00c0000-0000-4000-8000-00000000ab01';
        h.db.tables.fleet_repairs.push({ id: repairId, organization_id: ORG, user_ship_id: HULL.albatross, loan_id: null, operation_id: null, raised_by: M.owner, raised_at: isoIn(-HOUR), report: 'x', names_user_id: null, state: 'open', assignee_user_id: null, assigned_by: null, assigned_at: null, fault: null, estimate: null, cost: null, ready_by: null, account_id: null, parts_request_id: null, closed_at: null, closed_by: null, charge_posted_at: null, version: 0 });
        h.db.tables.notifications.push({ id: 2, organization_id: ORG, user_id: STAFF, type: 'fleet_repair', title: 'x', kind: 'action', category: 'work', source: 'fleet_repair', source_id: repairId, resolved_at: null, resolved_by: null, read: false });
        expect(await reg.removeHulls(ORG, A.owner, [HULL.albatross])).toEqual([HULL.albatross]);
        expect(openOwed(h.db, repairId)).toEqual([]);
        expect(owedRows(repairId)[0].resolved_by).toBe('system:withdrawn');
    });
});

describe('a take that lands after the repair, before its owed row is written', () => {
    it('the row is resolved as the take would have, never left owed', async () => {
        let repairId = '';
        h.hook = async () => {
            repairId = String((h.db.tables.fleet_repairs as Row[])[0].id);
            await repairs.takeRepair({ organizationId: ORG, actor: A.officer, repairId });
        };
        await repairs.raiseRepair({ organizationId: ORG, actor: A.owner, userShipId: HULL.albatross, report: 'Hull breach aft.' });
        expect(owedRows(repairId)).toHaveLength(1);
        expect(openOwed(h.db, repairId)).toEqual([]);
        expect(owedRows(repairId)[0].resolved_by).toBe(`user:${M.officer}`);
    });
});

describe('a gone assignee', () => {
    it('their job goes back to open, the hull Needs work, the staff row owed again (the raiser left out); a second call owes nothing', async () => {
        const repairId = await raised();
        await repairs.assignRepair({ organizationId: ORG, actor: A.officer, repairId, assigneeId: M.peer });
        expect(openOwed(h.db, repairId)).toEqual([]);
        expect(hull(HULL.albatross).condition).toBe('in_repair');
        expect((await fleetMemberGone(ORG, M.peer)).repairsReowed).toBe(1);
        expect(repairRow(repairId)).toMatchObject({ state: 'open', assignee_user_id: null, assigned_by: null, assigned_at: null });
        expect(hull(HULL.albatross).condition).toBe('needs_work');
        expect(openOwed(h.db, repairId)).toEqual([expect.objectContaining({ user_id: STAFF, type: 'fleet_repair' })]);
        // Owed again as the raise owed it: a member's hull (ALBATROSS) is never named to fleet staff.
        expect(h.sent.filter((n) => n.type === 'fleet_repair').at(-1)).toMatchObject({ excludeUserIds: [M.owner], title: 'A ship needs a repair' });
        expect((await fleetMemberGone(ORG, M.peer)).repairsReowed).toBe(0);
        expect(openOwed(h.db, repairId)).toHaveLength(1);
    });
});
